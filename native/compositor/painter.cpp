#include "painter.hpp"

#include "shaders.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <string_view>
#include <tuple>

namespace lc::compositor {
namespace {
// The shader's modes and vertex layout, from src/gfx/batch.ts.
constexpr float fillMode = 0, ringMode = 1, imageMode = 2, glyphMode = 3, glowMode = 4, lineMode = 5,
                gradientMode = 6, surfaceMode = 7, innerGlowMode = 8, backdropMode = 9;
constexpr std::size_t floats = 18, maximumQuads = 8192;
constexpr std::array<int, 6> sizes{2, 2, 4, 4, 4, 2};
constexpr std::array<const char *, 6> names{"a_pos", "a_uv", "a_color", "a_params", "a_shape", "a_local"};
constexpr float treated = 4096;
// The browser's limit for the copy that a backdrop needs.
constexpr std::int64_t maximumSnapshot = std::int64_t{16} * 1024 * 1024;

DrawOp operation(float code) { return static_cast<DrawOp>(code); }

/** Calls `visit(op, record, at)` for each record from `at`. It returns where to go on, or zero for the next. */
template <class Visit> void walk(std::span<const float> commands, const Visit &visit, std::size_t at = 0) {
  while (at < commands.size()) {
    const auto record = commands.subspan(at).first<commandStride>();
    const std::size_t next = visit(operation(record[0]), record, at);
    at = next == 0 ? at + commandStride : next;
  }
}

Rect clipBox(Scene::Record r) {
  return {.left = r[2], .top = r[3], .right = r[2] + r[4], .bottom = r[3] + r[5]};
}

/** The part of a surface that a clip command can leave visible. */
Rect clipped(const Transform &place, const Rect &inherited, Scene::Record r) {
  return r[1] == 0 ? inherited : inherited.intersect(place.bounds(clipBox(r)));
}
} // namespace

std::unique_ptr<Painter> GlPainter::create(std::unique_ptr<Surface> surface, const gl::Functions &functions,
                                           std::unique_ptr<Glyphs> glyphs) {
  std::unique_ptr<GlPainter> painter(new GlPainter(std::move(surface), functions, std::move(glyphs)));
  if (!painter->initialize())
    return {};
  return painter;
}

GlPainter::GlPainter(std::unique_ptr<Surface> surface, const gl::Functions &functions,
                     std::unique_ptr<Glyphs> glyphs)
    : surface_(std::move(surface)), gl_(functions), glyphs_(std::move(glyphs)) {}

GlPainter::~GlPainter() {
  release(0);
  if (snapshot_ != 0)
    gl_.DeleteTextures(1, &snapshot_);
  gl_.DeleteTextures(1, &blank_);
  gl_.DeleteBuffers(static_cast<int>(buffers_.size()), buffers_.data());
  gl_.DeleteProgram(program_);
}

bool GlPainter::initialize() {
  program_ = gl_.CreateProgram();
  for (const auto &[type, source] :
       {std::pair{gl::vertexShader, shaders::vertex}, std::pair{gl::fragmentShader, shaders::fragment}}) {
    const unsigned shader = gl_.CreateShader(type);
    const char *text = source.data();
    const int length = static_cast<int>(source.size());
    gl_.ShaderSource(shader, 1, &text, &length);
    gl_.CompileShader(shader);
    gl_.AttachShader(program_, shader);
    gl_.DeleteShader(shader);
  }
  for (unsigned index = 0; index < names.size(); index++)
    gl_.BindAttribLocation(program_, index, names.at(index));
  gl_.LinkProgram(program_);
  int linked = 0;
  gl_.GetProgramiv(program_, gl::linkStatus, &linked);
  if (linked == 0)
    return false;
  gl_.UseProgram(program_);
  viewport_ = gl_.GetUniformLocation(program_, "u_viewport");
  time_ = gl_.GetUniformLocation(program_, "u_time");
  lightAt_ = gl_.GetUniformLocation(program_, "u_light");
  int unit = 0;
  for (const char *name : {"u_image", "u_font0", "u_font1", "u_font2", "u_font3"})
    gl_.Uniform1i(gl_.GetUniformLocation(program_, name), unit++);

  gl_.GetIntegerv(gl::maximumTextureSize, &maximumSize_);
  const std::array<std::uint8_t, 4> clear{};
  blank_ = texture(1, 1, clear.data());
  gl_.GenBuffers(static_cast<int>(buffers_.size()), buffers_.data());
  std::vector<std::uint16_t> indices;
  indices.reserve(maximumQuads * 6);
  for (std::uint32_t corner = 0; corner < maximumQuads * 4; corner += 4)
    for (const std::uint32_t offset : {0U, 1U, 2U, 2U, 1U, 3U})
      indices.push_back(static_cast<std::uint16_t>(corner + offset));
  gl_.BindBuffer(gl::elementArrayBuffer, buffers_[1]);
  gl_.BufferData(gl::elementArrayBuffer, static_cast<std::intptr_t>(indices.size() * sizeof(std::uint16_t)),
                 indices.data(), gl::staticDraw);
  gl_.BindBuffer(gl::arrayBuffer, buffers_[0]);
  std::uintptr_t offset = 0;
  for (unsigned index = 0; index < sizes.size(); index++) {
    gl_.EnableVertexAttribArray(index);
    // OpenGL takes an offset into the bound buffer as a pointer.
    const auto *start = reinterpret_cast<const void *>(offset); // NOLINT(performance-no-int-to-ptr)
    gl_.VertexAttribPointer(index, sizes.at(index), gl::floating, 0, floats * sizeof(float), start);
    offset += static_cast<std::uintptr_t>(sizes.at(index)) * sizeof(float);
  }
  gl_.Enable(gl::blend);
  gl_.BlendFunc(gl::one, gl::oneMinusSourceAlpha);
  gl_.Enable(gl::scissorTest);
  gl_.ClearColor(0, 0, 0, 0);
  vertices_.resize(maximumQuads * 4 * floats);
  return true;
}

unsigned GlPainter::texture(int width, int height, const void *pixels) {
  unsigned name = 0;
  gl_.GenTextures(1, &name);
  // The driver may hand out a deleted name again, which would look bound already.
  bound_[0] = 0;
  bind(0, name);
  gl_.TexImage2D(gl::texture2d, 0, static_cast<int>(gl::rgba), width, height, 0, gl::rgba, gl::unsignedByte, pixels);
  for (const auto &[parameter, value] : {std::pair{gl::minFilter, gl::linear},
                                         {gl::magFilter, gl::linear},
                                         {gl::wrapS, gl::clampToEdge},
                                         {gl::wrapT, gl::clampToEdge}})
    gl_.TexParameteri(gl::texture2d, parameter, value);
  return name;
}

Image GlPainter::upload(const AddImage &image) {
  const bool fits =
      image.width > 0 && image.height > 0 && image.width <= maximumSize_ && image.height <= maximumSize_;
  const bool filled =
      image.pixels.size() == static_cast<std::size_t>(image.width) * static_cast<std::size_t>(image.height) * 4;
  if (!fits || (image.texture == 0 && !filled)) {
    if (image.texture != 0)
      gl_.DeleteTextures(1, &image.texture);
    return {};
  }
  const auto *uploaded =
      new Texture{.name = image.texture != 0 ? image.texture : texture(image.width, image.height, image.pixels.data()),
                  .width = image.width,
                  .height = image.height};
  // The compositor lets go of every image before this painter.
  return {uploaded, [this](const Texture *last) {
            gl_.DeleteTextures(1, &last->name);
            std::default_delete<const Texture>()(last);
          }};
}

void GlPainter::release(std::size_t keep) {
  for (; targets_.size() > keep; targets_.pop_back()) {
    gl_.DeleteFramebuffers(1, &targets_.back().framebuffer);
    gl_.DeleteTextures(1, &targets_.back().texture);
  }
}

bool GlPainter::draw(const Scene &scene, double now) {
  const auto &size = scene.size();
  return draw(scene, now, size.pixelWidth, size.pixelHeight);
}

bool GlPainter::sketch(const Scene &scene, double now) {
  const auto &size = scene.size();
  if (size.pixelWidth > maximumSize_ || size.pixelHeight > maximumSize_)
    return true;
  return draw(scene, now, std::max(width_, size.pixelWidth), std::max(height_, size.pixelHeight));
}

bool GlPainter::draw(const Scene &scene, double now, int width, int height) {
  const auto &size = scene.size();
  if (size.pixelWidth <= 0 || size.pixelHeight <= 0 || size.width <= 0 || size.height <= 0)
    return true;
  const Rect surface{.left = 0,
                     .top = 0,
                     .right = static_cast<float>(size.pixelWidth),
                     .bottom = static_cast<float>(size.pixelHeight)};
  start(width, height, surface, now);
  const Transform whole{.a = surface.right / size.width, .d = surface.bottom / size.height};
  return draw(scene, 0, scene.commands().size(), {.place = whole, .inherited = surface, .current = surface});
}

bool GlPainter::capture(const Scene &scene, const Capture &capture) {
  const auto &size = scene.size();
  if (size.pixelWidth <= 0 || size.pixelHeight <= 0 || size.width <= 0 || size.height <= 0)
    return true;
  const float across = static_cast<float>(size.pixelWidth) / size.width * capture.scale;
  const float down = static_cast<float>(size.pixelHeight) / size.height * capture.scale;
  const Rect shown{
      .left = 0, .top = 0, .right = std::ceil(capture.width * across), .bottom = std::ceil(capture.height * down)};
  if (shown.right > static_cast<float>(maximumSize_) || shown.bottom > static_cast<float>(maximumSize_))
    return true;
  // A part that fits needs no other size, which would cost the picture its surface.
  start(std::max(size.pixelWidth, static_cast<int>(shown.right)),
        std::max(size.pixelHeight, static_cast<int>(shown.bottom)), shown, capture.time);
  const Transform place{.a = across, .d = down, .x = -capture.x * across, .y = -capture.y * down};
  // The last record closes the layer.
  return draw(scene, scene.start(capture.layer), scene.end(capture.layer) - commandStride,
              {.place = place, .inherited = shown, .current = shown});
}

void GlPainter::start(int width, int height, const Rect &shown, double now) {
  if (width != width_ || height != height_) {
    release(0);
    if (snapshot_ != 0)
      gl_.DeleteTextures(1, &snapshot_);
    snapshot_ = 0;
    width_ = width;
    height_ = height;
  }
  surface_->resize(width_, height_);
  counts_ = {};
  quads_ = 0;
  if (glyphs_)
    glyphs_->begin();
  // An upload since the last picture may have changed a unit, or reused a deleted name.
  bound_.fill(0);
  wanted_.fill(0);
  gl_.Viewport(0, 0, width_, height_);
  gl_.Uniform2f(viewport_, static_cast<float>(width_), static_cast<float>(height_));
  gl_.Uniform1f(time_, static_cast<float>(now / 1000));
  clip_ = shown;
  painted_.assign(1, false);
  begin(0);
  scissor(shown);
  gl_.Clear(gl::colorBufferBit);
}

bool GlPainter::draw(const Scene &scene, std::size_t from, std::size_t to, const Level &root) {
  std::vector<Level> levels{root};
  std::size_t deepest = 0;
  const auto visit = [&](DrawOp op, Scene::Record record, std::size_t at) -> std::size_t {
    auto &level = levels.back();
    if (op == DrawOp::layerOpen) {
      const auto layer = static_cast<std::uint32_t>(record[1]);
      const auto end = scene.end(layer);
      const auto body = scene.commands().subspan(at + commandStride, end - at - commandStride);
      if (scene.omits(layer) || !open(scene, levels, record, body))
        return end;
      deepest = std::max(deepest, depth_);
    } else if (op == DrawOp::layerClose) {
      endClip(levels);
      close(levels.back(), levels[levels.size() - 2]);
      levels.pop_back();
    } else if (op == DrawOp::clip) {
      clip(levels, record);
      deepest = std::max(deepest, depth_);
    } else if (op == DrawOp::textRun) {
      text(scene, level, record);
    } else if (const auto drawn = shape(level.place, record, scene.images())) {
      emit(*drawn, level.alpha, level.current);
    }
    return 0;
  };
  walk(scene.commands().first(to), visit, from);
  endClip(levels);
  flush();
  // A fade that has ended gives its memory back.
  release(deepest);
  return surface_->present() && !failed_;
}

Transform GlPainter::place(const Scene &scene, const Transform &parent, Scene::Record r) {
  const auto value = [&](Property property) { return scene.value(r, property); };
  const float sx = value(Property::scaleX), sy = value(Property::scaleY), angle = value(Property::rotation);
  const float sin = std::sin(angle), cos = std::cos(angle);
  Transform own{.a = cos * sx, .b = sin * sx, .c = -sin * sy, .d = cos * sy};
  const float px = value(Property::anchorX) * r[4], py = value(Property::anchorY) * r[5];
  own.x = r[2] + value(Property::translateX) + px - (own.a * px) - (own.c * py);
  own.y = r[3] + value(Property::translateY) + py - (own.b * px) - (own.d * py);
  return parent.of(own);
}

bool GlPainter::open(const Scene &scene, std::vector<Level> &levels, Scene::Record r, std::span<const float> body) {
  const Level &parent = levels.back();
  const auto at = place(scene, parent.place, r);
  const float opacity = std::clamp(scene.value(r, Property::opacity), 0.0F, 1.0F);
  const Rect box{.left = 0, .top = 0, .right = r[4], .bottom = r[5]};
  const bool clips = r[15] != 0;
  const Rect inside = clips ? parent.current.intersect(at.bounds(box)) : parent.current;
  if (opacity <= 0 || inside.empty() || !(at.scale() > 0))
    return false;
  Level level{.place = at, .inherited = inside, .current = inside, .alpha = parent.alpha * opacity};
  // A scissor cuts along pixels. Anything else needs a soft edge.
  const float radius = std::max(0.0F, scene.value(r, Property::cornerRadius));
  const bool cut = clips && (radius > 0 || !at.upright());
  if (cut || opacity < 1) {
    // The last record closes the layer.
    const auto content = measure(scene, body.first(body.size() - commandStride), at, inside);
    if (content.shapes == 0)
      return false;
    // One shape fades alike on its own.
    // What is behind a backdrop is not on the layer's own texture, so its shapes fade on their own, as in the
    // browser. A cut layer's first backdrop finds it below.
    if (cut || (content.shapes > 1 && !content.backdrop)) {
      level.pass = Pass{.region = content.bounds.intersect(inside).pixels(),
                        .alpha = level.alpha,
                        .cut = cut,
                        .place = at,
                        .box = box,
                        .radius = radius};
      level.alpha = 1;
      divert(*level.pass);
    }
  }
  levels.push_back(level);
  return true;
}

void GlPainter::divert(const Pass &pass) {
  flush();
  begin(depth_ + 1);
  painted_.resize(depth_);
  painted_.push_back(false);
  scissor(pass.region);
  gl_.Clear(gl::colorBufferBit);
  counts_.passes++;
}

void GlPainter::clip(std::vector<Level> &levels, Scene::Record record) {
  endClip(levels);
  auto &level = levels.back();
  level.current = clipped(level.place, level.inherited, record);
  // A scissor cuts along pixels, so a turned box needs a mask.
  if (record[1] == 0 || level.place.upright() || level.current.empty())
    return;
  Level inner{.place = level.place, .inherited = level.current, .current = level.current, .turnedClip = true};
  inner.pass = Pass{.region = level.current.pixels(),
                    .alpha = level.alpha,
                    .cut = true,
                    .place = level.place,
                    .box = clipBox(record)};
  divert(*inner.pass);
  levels.push_back(inner);
}

void GlPainter::endClip(std::vector<Level> &levels) {
  if (!levels.back().turnedClip)
    return;
  close(levels.back(), levels[levels.size() - 2]);
  levels.pop_back();
}

void GlPainter::close(const Level &level, const Level &parent) {
  if (!level.pass)
    return;
  flush();
  const unsigned drawn = targets_[depth_ - 1].texture;
  begin(depth_ - 1);
  const auto &pass = *level.pass;
  const auto width = static_cast<float>(width_), height = static_cast<float>(height_);
  const auto texel = [&](float x, float y) { return std::pair{x / width, 1 - (y / height)}; };
  Shape shape{.place = {}, .box = pass.region, .pad = 0};
  shape.top.fill(pass.alpha);
  shape.bottom = shape.top;
  shape.params = {imageMode};
  if (!pass.cut) {
    // The texture covers the surface, so each pixel reads itself. Far edges leave the corners alone.
    shape.shape = {width, height, 0, 0};
  } else {
    const float scale = pass.place.scale();
    const float halfWidth = (pass.box.right - pass.box.left) / 2 * scale;
    const float halfHeight = (pass.box.bottom - pass.box.top) / 2 * scale;
    shape.place = pass.place;
    shape.box = pass.box;
    shape.pad = 1;
    shape.shape = {halfWidth, halfHeight, std::min({pass.radius * scale, halfWidth, halfHeight}), 0};
  }
  image(drawn);
  clip(parent.current.intersect(pass.region));
  // Texture coordinates follow each corner's place on the surface, whatever the layer's rotation.
  const std::size_t first = quads_;
  const Rect outer = shape.box.grow(shape.pad / shape.place.scale());
  quad(shape, outer, outer.top, outer.bottom, shape.top, shape.bottom);
  for (std::size_t corner = 0; corner < 4; corner++) {
    float *vertex = &vertices_[((first * 4) + corner) * floats];
    std::tie(vertex[2], vertex[3]) = texel(vertex[0], vertex[1]);
  }
  // The texture is cleared for the next pass.
  flush();
}

GlPainter::Content GlPainter::measure(const Scene &scene, std::span<const float> body, const Transform &place,
                                      const Rect &clip) {
  struct Inner {
    Transform place;
    Rect inherited, current;
  };
  std::vector<Inner> levels{{.place = place, .inherited = clip, .current = clip}};
  Content result;
  walk(body, [&](DrawOp op, Scene::Record record, std::size_t) -> std::size_t {
    auto &level = levels.back();
    if (op == DrawOp::layerOpen) {
      const auto at = GlPainter::place(scene, level.place, record);
      const Rect inside =
          record[15] == 0
              ? level.current
              : level.current.intersect(at.bounds({.left = 0, .top = 0, .right = record[4], .bottom = record[5]}));
      levels.push_back({.place = at, .inherited = inside, .current = inside});
    } else if (op == DrawOp::layerClose) {
      levels.pop_back();
    } else if (op == DrawOp::clip) {
      level.current = clipped(level.place, level.inherited, record);
    } else if (op == DrawOp::textRun) {
      const auto seen = textBounds(scene, level.place, record).intersect(level.current);
      if (!seen.empty()) {
        result.bounds = result.bounds.join(seen);
        // Its glyphs may overlap.
        result.shapes += 2;
      }
    } else if (const auto drawn = shape(level.place, record, scene.images())) {
      const auto seen = bounds(*drawn).intersect(level.current);
      if (!seen.empty()) {
        result.bounds = result.bounds.join(seen);
        result.shapes++;
        result.backdrop |= drawn->params[0] == backdropMode;
      }
    }
    return 0;
  });
  return result;
}

std::optional<GlPainter::Shape> GlPainter::shape(const Transform &place, Scene::Record r,
                                                 const std::vector<Image> &images) {
  const float scale = place.scale();
  if (!(scale > 0))
    return {};
  Shape result{.place = place, .box = {r[1], r[2], r[1] + r[3], r[2] + r[4]}, .top = {r[5], r[6], r[7], r[8]}};
  result.bottom = result.top;
  const float hw = r[3] / 2 * scale, hh = r[4] / 2 * scale;
  const auto rounded = [&](float radius) { return std::min({radius * scale, hw, hh}); };
  // A treated shape keeps its corners, edges and overhang after its ordinary fields.
  const auto surface = [&](std::size_t tail, float stroke) {
    const auto flags = static_cast<unsigned>(r[tail]);
    result.params = {surfaceMode, static_cast<float>(flags & 255U), static_cast<float>((flags >> 8U) & 15U),
                     stroke * scale};
    for (std::size_t corner = 0; corner < 4; corner++)
      result.shape.at(corner) = r[tail + 1 + corner] * scale;
    result.uv = {.left = hw, .top = hh, .right = hw, .bottom = hh};
    result.box = {.left = r[1] - r[tail + 5],
                  .top = r[2] - r[tail + 6],
                  .right = r[1] + r[3] + r[tail + 5],
                  .bottom = r[2] + r[4] + r[tail + 6]};
  };
  switch (operation(r[0])) {
  case DrawOp::innerGlow:
    surface(14, -r[13]);
    result.params[0] = innerGlowMode;
    result.light = {r[9] * scale, r[10] * scale, r[11] * scale, r[12]};
    break;
  case DrawOp::backdrop:
    surface(14, 0);
    result.params[0] = backdropMode;
    result.light = {0, 0, r[9] * scale, r[9] * scale};
    break;
  case DrawOp::rect:
    if (r[11] >= treated)
      surface(11, 0);
    else {
      result.params = {fillMode};
      result.shape = {hw, hh, rounded(r[9]), 0};
    }
    break;
  case DrawOp::ring:
    if (!(r[10] > 0))
      return {};
    if (r[11] >= treated)
      surface(11, r[10]);
    else if (r[13] > 0) {
      // A round-capped arc, clockwise in degrees: the start, then the sweep.
      constexpr float radians = std::numbers::pi_v<float> / 180;
      const float half = r[13] / 2 * radians, middle = (r[12] * radians) + half;
      result.params = {ringMode, hw - (r[10] / 2 * scale), r[10] / 2 * scale, 1};
      result.shape = {std::cos(middle), std::sin(middle), std::cos(half), std::sin(half)};
    } else {
      result.params = {ringMode};
      result.shape = {hw, hh, rounded(r[9]), r[10] * scale};
    }
    break;
  case DrawOp::gradient:
    result.bottom = {r[9], r[10], r[11], r[12]};
    if (r[14] >= treated)
      surface(14, 0);
    else {
      // The shader mixes these itself. They travel without their alpha.
      const float alpha = r[12] == 0 ? 1e-6F : r[12];
      result.bottom = result.top;
      result.params = {gradientMode, r[9] / alpha, r[10] / alpha, r[11] / alpha};
      result.shape = {hw, hh, rounded(r[13]), r[12]};
    }
    break;
  case DrawOp::image:
    result.pad = 0;
    result.uv = {.left = r[9], .top = r[10], .right = r[11], .bottom = r[12]};
    result.texture = &images[static_cast<std::size_t>(r[13])];
    // A mask is white already, so it takes the tint without the negative marker.
    result.params = {imageMode, r[15], std::max(0.0F, r[16]), 0};
    result.shape = {hw, hh, rounded(r[14]), 0};
    break;
  case DrawOp::glyph:
    result.pad = 0;
    result.uv = {.left = r[9], .top = r[10], .right = r[11], .bottom = r[12]};
    result.texture = &images[static_cast<std::size_t>(r[13])];
    result.params = {glyphMode, 0, r[14] * scale, r[15]};
    break;
  case DrawOp::glow:
    if (!(r[3] > 0 && r[4] > 0))
      return {};
    result.box = {.left = r[1] - r[3], .top = r[2] - r[4], .right = r[1] + r[3], .bottom = r[2] + r[4]};
    result.params = {glowMode, r[11], r[12], 0};
    result.shape = {r[3] * scale, r[4] * scale, r[9], r[10]};
    break;
  case DrawOp::line: {
    // A capsule along its own x axis.
    const float dx = r[3] - r[1], dy = r[4] - r[2];
    const float length = std::max(std::hypot(dx, dy), 1e-3F), half = r[9] / 2;
    result.place = place.of({.a = dx / length,
                             .b = dy / length,
                             .c = -dy / length,
                             .d = dx / length,
                             .x = (r[1] + r[3]) / 2,
                             .y = (r[2] + r[4]) / 2});
    if (dx == 0 && dy == 0)
      result.place = place.of({.x = r[1], .y = r[2]});
    result.box = {.left = (-length / 2) - half, .top = -half, .right = (length / 2) + half, .bottom = half};
    result.params = {lineMode, r[11] * scale, 0, 0};
    result.shape = {length / 2 * scale, half * scale, r[10] * scale, 0};
    break;
  }
  default:
    return {};
  }
  if (result.top[3] <= 0 && result.bottom[3] <= 0 && result.params[0] != gradientMode)
    return {};
  return result;
}

Rect GlPainter::bounds(const Shape &shape) {
  return shape.place.bounds(shape.box.grow(shape.pad / shape.place.scale()));
}

void GlPainter::emit(const Shape &shape, float alpha, const Rect &region) {
  if (bounds(shape).intersect(region).empty())
    return;
  if (shape.params[0] == backdropMode && !copyBehind(shape, region))
    return;
  clip(region);
  if (shape.params[0] == innerGlowMode)
    light(shape.light);
  // A shape needs up to three quads, all with the same textures.
  if (quads_ + 3 > maximumQuads)
    flush();
  Shape shown = shape;
  for (auto *color : {&shown.top, &shown.bottom})
    for (float &channel : *color)
      channel *= alpha;
  if (shown.params[0] == gradientMode)
    shown.shape[3] *= alpha;
  if (shown.texture != nullptr) {
    const unsigned name = (*shown.texture)->name;
    if (shown.params[0] == glyphMode)
      shown.params[1] = unit(name);
    else
      image(name);
  }
  const Rect outer = shown.box.grow(shown.pad / shown.place.scale());
  if (shown.top == shown.bottom) {
    quad(shown, outer, outer.top, outer.bottom, shown.top, shown.bottom);
    return;
  }
  // Above and below the box itself, a treated gradient keeps its end colors.
  const float middle = (outer.top + outer.bottom) / 2, half = shown.uv.top / shown.place.scale();
  quad(shown, outer, outer.top, middle - half, shown.top, shown.top);
  quad(shown, outer, middle - half, middle + half, shown.top, shown.bottom);
  quad(shown, outer, middle + half, outer.bottom, shown.bottom, shown.bottom);
}

void GlPainter::quad(const Shape &shape, const Rect &outer, float top, float bottom, const Color &above,
                     const Color &below) {
  const auto &m = shape.place;
  const float scale = m.scale();
  const float middleX = (outer.left + outer.right) / 2, middleY = (outer.top + outer.bottom) / 2;
  float *out = &vertices_[quads_ * 4 * floats];
  for (const bool down : {false, true})
    for (const bool across : {false, true}) {
      const float x = across ? outer.right : outer.left, y = down ? bottom : top;
      *out++ = (m.a * x) + (m.c * y) + m.x;
      *out++ = (m.b * x) + (m.d * y) + m.y;
      *out++ = across ? shape.uv.right : shape.uv.left;
      *out++ = down ? shape.uv.bottom : shape.uv.top;
      out = std::ranges::copy(down ? below : above, out).out;
      out = std::ranges::copy(shape.params, out).out;
      out = std::ranges::copy(shape.shape, out).out;
      *out++ = (x - middleX) * scale;
      *out++ = (y - middleY) * scale;
    }
  quads_++;
}

void GlPainter::begin(std::size_t depth) {
  depth_ = depth;
  if (depth > targets_.size()) {
    Target target;
    target.texture = texture(width_, height_, nullptr);
    gl_.GenFramebuffers(1, &target.framebuffer);
    gl_.BindFramebuffer(gl::framebuffer, target.framebuffer);
    gl_.FramebufferTexture2D(gl::framebuffer, gl::colorAttachment0, gl::texture2d, target.texture, 0);
    failed_ |= gl_.CheckFramebufferStatus(gl::framebuffer) != gl::framebufferComplete;
    targets_.push_back(target);
    return;
  }
  gl_.BindFramebuffer(gl::framebuffer, depth == 0 ? 0 : targets_[depth - 1].framebuffer);
}

namespace {
/** The fragments that a record draws: one of them, counted from 1, or all. */
std::span<const Run::Fragment> fragments(const Run &run, Scene::Record r) {
  const std::span all(run.fragments);
  return r[14] == 0 ? all : all.subspan(static_cast<std::size_t>(r[14]) - 1, 1);
}
/** Larger glyphs are stretched from this many pixels. */
constexpr float largestGlyph = 256, farEdge = 4096;

/** The luminance of a premultiplied color, in eight steps. */
int toneOf(const std::array<float, 4> &color) {
  const auto linear = [&](std::size_t channel) {
    const float value = std::clamp(color.at(channel) / color[3], 0.0F, 1.0F);
    return value <= 0.04045F ? value / 12.92F : std::pow((value + 0.055F) / 1.055F, 2.4F);
  };
  const float light = (0.2126F * linear(0)) + (0.7152F * linear(1)) + (0.0722F * linear(2));
  const float shown = light <= 0.0031308F ? light * 12.92F : (1.055F * std::pow(light, 1 / 2.4F)) - 0.055F;
  return std::min(7, static_cast<int>(shown * 255) / 32);
}
} // namespace

Rect GlPainter::textBounds(const Scene &scene, const Transform &place, Scene::Record r) {
  Rect result;
  if (r[8] <= 0 && r[12] <= 0)
    return result;
  const auto at = place.of({.a = r[4], .d = r[4], .x = r[2], .y = r[3]});
  for (const auto &fragment : fragments(scene.text(static_cast<std::uint32_t>(r[1])), r))
    for (const auto &glyph : fragment.glyphs)
      // No face draws further than this from a glyph's origin, or nearly none.
      result = result.join(at.bounds(Rect{.left = glyph.x, .top = glyph.y, .right = glyph.x, .bottom = glyph.y}.grow(
          fragment.size * 2)));
  return result;
}

void GlPainter::text(const Scene &scene, const Level &level, Scene::Record r) {
  if (!glyphs_)
    return;
  const auto at = level.place.of({.a = r[4], .d = r[4], .x = r[2], .y = r[3]});
  const float scale = at.scale();
  if (!(scale > 0))
    return;
  const Color normal{r[5], r[6], r[7], r[8]}, emphasis{r[9], r[10], r[11], r[12]};
  // Glyphs that stand upright are drawn pixel by pixel. Others are filtered.
  const bool upright = at.a > 0 && at.a == at.d && at.b == 0 && at.c == 0;
  for (const auto &fragment : fragments(scene.text(static_cast<std::uint32_t>(r[1])), r)) {
    const Color &color = fragment.emphasis ? emphasis : normal;
    if (color[3] <= 0 || !(fragment.size > 0))
      continue;
    const float drawn = std::min(scale, largestGlyph / fragment.size);
    const int tone = toneOf(color);
    for (const auto &glyph : fragment.glyphs) {
      const float x = (at.a * glyph.x) + (at.c * glyph.y) + at.x, y = (at.b * glyph.x) + (at.d * glyph.y) + at.y;
      if (Rect{.left = x, .top = y, .right = x, .bottom = y}.grow(fragment.size * scale * 2)
              .intersect(level.current)
              .empty())
        continue;
      const bool exact = upright && drawn == scale;
      // The nearest quarter of a pixel across, and the nearest pixel down.
      const float quarters = exact ? std::floor((x * 4) + 0.5F) : 0;
      const float left = std::floor(quarters / 4);
      const auto *placed =
          glyphs_->find(fragment.font, glyph.id, drawn, static_cast<int>(quarters - (left * 4)), tone);
      if (placed == nullptr)
        continue;
      Shape shape{.place = {.x = left, .y = std::floor(y + 0.5F)}, .box = placed->box, .pad = 0, .top = color};
      if (!exact)
        shape.place = at.of({.a = 1 / drawn, .d = 1 / drawn, .x = glyph.x, .y = glyph.y});
      if (placed->colored)
        shape.top.fill(color[3]);
      shape.bottom = shape.top;
      shape.params = {imageMode};
      // Far edges leave the corners alone.
      shape.shape = {farEdge, farEdge, 0, 0};
      shape.uv = placed->uv;
      shape.texture = placed->page;
      emit(shape, level.alpha, level.current);
    }
  }
}

void GlPainter::image(unsigned texture) {
  if (wanted_[0] == texture)
    return;
  if (wanted_[0] != 0)
    flush();
  wanted_[0] = texture;
}

void GlPainter::light(const Color &light) {
  if (light == wantedLight_)
    return;
  flush();
  wantedLight_ = light;
}

bool GlPainter::copyBehind(const Shape &shape, const Rect &region) {
  const auto width = static_cast<float>(width_), height = static_cast<float>(height_);
  // Each sample reaches two sigmas, and a filtered one the next pixel too.
  const float reach = (2 * shape.light[3]) + 2;
  const Rect area = bounds(shape)
                        .intersect(region)
                        .grow(reach)
                        .intersect({.left = 0, .top = 0, .right = width, .bottom = height})
                        .pixels();
  if (area.empty() || std::int64_t{width_} * height_ > maximumSnapshot || std::max(width_, height_) > maximumSize_)
    return false;
  flush();
  if (snapshot_ == 0)
    snapshot_ = texture(width_, height_, nullptr);
  // A layer that has drawn nothing yet shows what is below it.
  std::size_t from = depth_;
  while (from > 0 && !painted_[from])
    from--;
  if (from != depth_)
    gl_.BindFramebuffer(gl::framebuffer, from == 0 ? 0 : targets_[from - 1].framebuffer);
  // The copy goes to the active unit, and a texture that is bound already does not make its own active.
  gl_.ActiveTexture(gl::texture0);
  bind(0, snapshot_);
  const int left = static_cast<int>(area.left), bottom = height_ - static_cast<int>(area.bottom);
  gl_.CopyTexSubImage2D(gl::texture2d, 0, left, bottom, left, bottom, static_cast<int>(area.right - area.left),
                        static_cast<int>(area.bottom - area.top));
  if (from != depth_)
    gl_.BindFramebuffer(gl::framebuffer, depth_ == 0 ? 0 : targets_[depth_ - 1].framebuffer);
  image(snapshot_);
  light({width, height, shape.light[2], shape.light[3]});
  return true;
}

float GlPainter::unit(unsigned texture) {
  for (;;) {
    for (std::size_t slot = 1; slot < wanted_.size(); slot++) {
      if (wanted_.at(slot) == 0)
        wanted_.at(slot) = texture;
      if (wanted_.at(slot) == texture)
        return static_cast<float>(slot - 1);
    }
    flush();
    std::ranges::fill(std::span(wanted_).subspan(1), 0U);
  }
}

void GlPainter::clip(const Rect &rect) {
  if (rect == clip_)
    return;
  flush();
  clip_ = rect;
}

void GlPainter::scissor(const Rect &rect) const {
  const Rect r = rect.pixels();
  gl_.Scissor(static_cast<int>(r.left), height_ - static_cast<int>(r.bottom),
              std::max(0, static_cast<int>(r.right - r.left)), std::max(0, static_cast<int>(r.bottom - r.top)));
}

void GlPainter::bind(std::size_t unit, unsigned texture) {
  if (bound_.at(unit) == texture)
    return;
  gl_.ActiveTexture(gl::texture0 + static_cast<unsigned>(unit));
  gl_.BindTexture(gl::texture2d, texture);
  bound_.at(unit) = texture;
}

void GlPainter::flush() {
  if (quads_ == 0)
    return;
  // An empty unit still needs a texture, and not the one this draws to.
  for (std::size_t unit = 0; unit < wanted_.size(); unit++)
    bind(unit, wanted_.at(unit) == 0 ? blank_ : wanted_.at(unit));
  wanted_[0] = 0;
  if (light_ != wantedLight_) {
    light_ = wantedLight_;
    gl_.Uniform4f(lightAt_, light_[0], light_[1], light_[2], light_[3]);
  }
  painted_[depth_] = true;
  scissor(clip_);
  gl_.BufferData(gl::arrayBuffer, static_cast<std::intptr_t>(quads_ * 4 * floats * sizeof(float)), vertices_.data(),
                 gl::streamDraw);
  gl_.DrawElements(gl::triangles, static_cast<int>(quads_ * 6), gl::unsignedShort, nullptr);
  counts_.quads += static_cast<unsigned>(quads_);
  counts_.draws++;
  quads_ = 0;
}
} // namespace lc::compositor
