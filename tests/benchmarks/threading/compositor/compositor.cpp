#include "compositor.hpp"

#include "gl.hpp"

#include <algorithm>
#include <cmath>

namespace ludic::compositor {
namespace {
namespace motion = lc::engine::motion;

// Command codes and fields: src/platform/draw-ops.ts and docs/PORTABILITY.md.
enum Operation : std::uint8_t { rect, ring, gradient, image, glyph, glow, line, clipping, text, open, reuse, close };
// Shader modes and the vertex layout: src/gfx/batch.ts, whose shader source this uses unchanged.
enum Mode : std::uint8_t { fillMode = 0, ringMode = 1, glyphMode = 3, gradientMode = 6 };
constexpr std::size_t floats = 18;
constexpr std::size_t maximumQuads = 8192;
constexpr std::array<int, 6> attributes{2, 2, 4, 4, 4, 2};
constexpr std::array<const char *, 6> attributeNames{"a_pos", "a_uv", "a_color", "a_params", "a_shape", "a_local"};

constexpr double touchDecay = 0.998; // src/platform/touch-glide.ts
constexpr motion::SpringSpec rubberBand{.response = 350, .dampingFraction = 1};

Operation operation(float code) { return static_cast<Operation>(code); }

Rect bounds(const Placement &m, const Rect &r) {
  const float x = (m.a * r.left) + (m.c * r.top) + m.x;
  const float y = (m.b * r.left) + (m.d * r.top) + m.y;
  const float wx = m.a * (r.right - r.left), wy = m.b * (r.right - r.left);
  const float hx = m.c * (r.bottom - r.top), hy = m.d * (r.bottom - r.top);
  return {.left = x + std::min(0.0F, wx) + std::min(0.0F, hx),
          .top = y + std::min(0.0F, wy) + std::min(0.0F, hy),
          .right = x + std::max(0.0F, wx) + std::max(0.0F, hx),
          .bottom = y + std::max(0.0F, wy) + std::max(0.0F, hy)};
}
} // namespace

Rect Rect::intersect(const Rect &other) const {
  Rect result{.left = std::max(left, other.left),
              .top = std::max(top, other.top),
              .right = std::min(right, other.right),
              .bottom = std::min(bottom, other.bottom)};
  result.right = std::max(result.left, result.right);
  result.bottom = std::max(result.top, result.bottom);
  return result;
}

void Motion::start(const motion::Spec &spec, double from, double velocity, double target, double now) {
  spec_ = spec;
  from_ = value_ = from;
  initial_ = velocity_ = velocity;
  target_ = target;
  start_ = now;
  moving_ = true;
}

void Motion::retarget(const motion::Spec &spec, double target, double now) {
  sample(now);
  start(spec, value_, velocity_, target, now);
}

void Motion::set(double value) {
  value_ = target_ = value;
  velocity_ = 0;
  moving_ = false;
}

void Motion::sample(double now) {
  if (!moving_)
    return;
  const auto result =
      motion::sampleVector(spec_, {&from_, 1}, {&target_, 1}, std::max(0.0, now - start_), {&initial_, 1});
  value_ = result.value.front();
  velocity_ = result.velocity.front();
  moving_ = !result.settled;
}

bool Compositor::initialize(std::span<const char> vertex, std::span<const char> fragment) {
  program_ = gl::CreateProgram();
  for (const auto &[type, source] : {std::pair{gl::vertexShader, vertex}, std::pair{gl::fragmentShader, fragment}}) {
    const unsigned shader = gl::CreateShader(type);
    const char *text = source.data();
    const int length = static_cast<int>(source.size());
    gl::ShaderSource(shader, 1, &text, &length);
    gl::CompileShader(shader);
    gl::AttachShader(program_, shader);
  }
  for (unsigned index = 0; index < attributes.size(); index++)
    gl::BindAttribLocation(program_, index, attributeNames.at(index));
  gl::LinkProgram(program_);
  int linked = 0;
  gl::GetProgramiv(program_, gl::linkStatus, &linked);
  if (linked == 0)
    return false;
  gl::UseProgram(program_);
  viewport_ = gl::GetUniformLocation(program_, "u_viewport");
  gl::Uniform1f(gl::GetUniformLocation(program_, "u_time"), 0);
  gl::Uniform1i(gl::GetUniformLocation(program_, "u_image"), 0);
  // One atlas is enough here. Every font sampler reads it.
  for (const char *name : {"u_font0", "u_font1", "u_font2", "u_font3"})
    gl::Uniform1i(gl::GetUniformLocation(program_, name), 1);

  std::array<unsigned, 2> buffers{};
  gl::GenBuffers(2, buffers.data());
  vertexBuffer_ = buffers[0];
  std::vector<std::uint16_t> indices;
  indices.reserve(maximumQuads * 6);
  for (std::uint32_t corner = 0; corner < maximumQuads * 4; corner += 4)
    for (const std::uint32_t offset : {0U, 1U, 2U, 2U, 1U, 3U})
      indices.push_back(static_cast<std::uint16_t>(corner + offset));
  gl::BindBuffer(gl::elementArrayBuffer, buffers[1]);
  gl::BufferData(gl::elementArrayBuffer, static_cast<std::intptr_t>(indices.size() * sizeof(std::uint16_t)),
                 indices.data(), gl::staticDraw);
  gl::BindBuffer(gl::arrayBuffer, vertexBuffer_);
  std::uintptr_t offset = 0;
  for (unsigned index = 0; index < attributes.size(); index++) {
    gl::EnableVertexAttribArray(index);
    gl::VertexAttribPointer(index, attributes.at(index), gl::floating, 0, floats * sizeof(float),
                            reinterpret_cast<const void *>(offset)); // NOLINT(performance-no-int-to-ptr)
    offset += static_cast<std::uintptr_t>(attributes.at(index)) * sizeof(float);
  }
  vertices_.resize(maximumQuads * 4 * floats);
  return true;
}

bool Compositor::commit(std::span<const float> commands) {
  if (commands.size() % stride != 0)
    return false;
  std::vector<float> next;
  next.reserve(std::max(commands.size(), commands_.size()));
  std::unordered_map<std::uint32_t, Range> layers;
  std::vector<std::uint32_t> stack;
  const auto append = [&](std::span<const float> record) {
    const auto at = next.size();
    next.insert(next.end(), record.begin(), record.end());
    if (operation(record[0]) == open || operation(record[0]) == reuse) {
      const auto id = static_cast<std::uint32_t>(record[1]);
      next[at] = open;
      stack.push_back(id);
      return layers.emplace(id, Range{.start = at + stride, .end = 0}).second;
    }
    if (operation(record[0]) == close) {
      if (stack.empty())
        return false;
      layers.at(stack.back()).end = at + stride;
      stack.pop_back();
    }
    return true;
  };
  for (std::size_t at = 0; at < commands.size(); at += stride) {
    if (!append(commands.subspan(at, stride)))
      return false;
    if (operation(commands[at]) != reuse)
      continue;
    const auto found = layers_.find(stack.back());
    if (found == layers_.end())
      return false;
    for (auto i = found->second.start; i < found->second.end; i += stride)
      if (!append(std::span(commands_).subspan(i, stride)))
        return false;
  }
  if (!stack.empty())
    return false;
  commands_ = std::move(next);
  layers_ = std::move(layers);
  std::erase_if(motions_, [&](const auto &entry) {
    return !layers_.contains(static_cast<std::uint32_t>(entry.first >> 8));
  });
  return true;
}

void Compositor::animate(std::uint32_t layer, Property property, double from, double target, double response,
                         double damping, double now) {
  const motion::Spec spec{motion::SpringSpec{.response = response, .dampingFraction = damping}};
  const auto [entry, inserted] = motions_.try_emplace(key(layer, property), from);
  if (inserted)
    entry->second.start(spec, from, 0, target, now);
  else
    entry->second.retarget(spec, target, now);
}

void Compositor::assign(std::uint32_t layer, Property property, double value) {
  motions_.insert_or_assign(key(layer, property), Motion{value});
}

void Compositor::scrollable(std::uint32_t layer, double limit) { scrolls_[layer].limit = limit; }

void Compositor::scrollBy(std::uint32_t layer, double delta, double now) {
  auto &scroll = scrolls_.at(layer);
  scroll.offset.sample(now);
  scroll.offset.set(std::clamp(scroll.offset.value() + delta, 0.0, scroll.limit));
  scroll.turnAt = std::numeric_limits<double>::infinity();
}

void Compositor::fling(std::uint32_t layer, double velocity, double now) {
  auto &scroll = scrolls_.at(layer);
  scroll.offset.sample(now);
  const double from = scroll.offset.value(), edge = std::clamp(from, 0.0, scroll.limit);
  scroll.turnAt = std::numeric_limits<double>::infinity();
  // Already past an end, or leaving from it: there is nothing to coast through, so spring back at once.
  if (from != edge || (velocity < 0 && from <= 0) || (velocity > 0 && from >= scroll.limit)) {
    scroll.offset.start({rubberBand}, from, velocity, edge, now);
    return;
  }
  scroll.offset.start({motion::DecaySpec{.rate = touchDecay}}, from, velocity, 0, now);
  // The end is reached at an exact time, not at whichever frame first sees it passed. Every clock
  // that samples this coast then agrees, however many frames it draws.
  scroll.turnTo = velocity < 0 ? 0 : scroll.limit;
  const double left = 1 + ((scroll.turnTo - from) * 1000 * std::log(touchDecay) / velocity);
  if (velocity != 0 && left > 0)
    scroll.turnAt = now + (std::log(left) / std::log(touchDecay));
  scroll.turnVelocity = velocity * left;
}

bool Compositor::advance(double now) {
  bool moving = false;
  for (auto &[id, value] : motions_) {
    value.sample(now);
    moving |= value.moving();
  }
  for (auto &[id, scroll] : scrolls_) {
    if (now >= scroll.turnAt) {
      scroll.offset.start({rubberBand}, scroll.turnTo, scroll.turnVelocity, scroll.turnTo, scroll.turnAt);
      scroll.turnAt = std::numeric_limits<double>::infinity();
    }
    scroll.offset.sample(now);
    moving |= scroll.offset.moving();
  }
  return moving;
}

double Compositor::presented(std::uint32_t layer, Property property) const {
  if (property == Property::translateY)
    if (const auto scroll = scrolls_.find(layer); scroll != scrolls_.end())
      return -scroll->second.offset.value();
  if (const auto found = motions_.find(key(layer, property)); found != motions_.end())
    return found->second.value();
  // The model value, from the layer's own record.
  const auto found = layers_.find(layer);
  if (found == layers_.end())
    return 0;
  return commands_[found->second.start - stride + 8 + static_cast<std::size_t>(property)];
}

Placement Compositor::place(const Placement &parent, Record r) const {
  const auto id = static_cast<std::uint32_t>(r[1]);
  const auto value = [&](Property property) { return static_cast<float>(presented(id, property)); };
  const float sx = value(Property::scaleX), sy = value(Property::scaleY), angle = value(Property::rotation);
  const float sin = std::sin(angle), cos = std::cos(angle);
  const float a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
  const float px = r[6] * r[4], py = r[7] * r[5];
  const float x = r[2] + value(Property::translateX) + px - (a * px) - (c * py);
  const float y = r[3] + value(Property::translateY) + py - (b * px) - (d * py);
  return {.a = (parent.a * a) + (parent.c * b),
          .b = (parent.b * a) + (parent.d * b),
          .c = (parent.a * c) + (parent.c * d),
          .d = (parent.b * c) + (parent.d * d),
          .x = (parent.a * x) + (parent.c * y) + parent.x,
          .y = (parent.b * x) + (parent.d * y) + parent.y,
          .scale = parent.scale * std::sqrt(std::abs(sx * sy)),
          // Overlapping children of a translucent layer need an offscreen pass, which this leaves out.
          .alpha = parent.alpha * std::clamp(value(Property::opacity), 0.0F, 1.0F)};
}

void Compositor::draw(int width, int height, unsigned atlas) {
  width_ = width;
  height_ = height;
  drawn_ = draws_ = skipped_ = 0;
  pending_ = 0;
  gl::Viewport(0, 0, width, height);
  gl::Disable(gl::scissorTest);
  gl::ClearColor(0, 0, 0, 0);
  gl::Clear(gl::colorBufferBit);
  gl::Enable(gl::scissorTest);
  gl::Enable(gl::blend);
  gl::BlendFunc(gl::one, gl::oneMinusSourceAlpha);
  gl::UseProgram(program_);
  gl::Uniform2f(viewport_, static_cast<float>(width), static_cast<float>(height));
  gl::ActiveTexture(gl::texture0 + 1);
  gl::BindTexture(gl::texture2d, atlas);

  struct Level {
    Placement placement;
    Rect inherited, current;
  };
  const Rect surface{.left = 0, .top = 0, .right = static_cast<float>(width), .bottom = static_cast<float>(height)};
  std::vector<Level> levels{{.placement = {}, .inherited = surface, .current = surface}};
  clip_ = surface;
  for (std::size_t at = 0; at < commands_.size(); at += stride) {
    const Record r = std::span(commands_).subspan(at).first<stride>();
    auto &level = levels.back();
    switch (operation(r[0])) {
    case open: {
      const auto placement = place(level.placement, r);
      Rect inside = level.current;
      if (r[15] != 0)
        inside = inside.intersect(bounds(placement, {.left = 0, .top = 0, .right = r[4], .bottom = r[5]}));
      levels.push_back({.placement = placement, .inherited = inside, .current = inside});
      break;
    }
    case close:
      levels.pop_back();
      break;
    case clipping:
      level.current = level.inherited;
      if (r[1] != 0)
        level.current = level.current.intersect(
            bounds(level.placement, {.left = r[2], .top = r[3], .right = r[2] + r[4], .bottom = r[3] + r[5]}));
      break;
    default:
      clip(level.current);
      primitive(level.placement, r);
    }
  }
  flush();
}

void Compositor::primitive(const Placement &placement, Record r) {
  const float s = placement.scale;
  const Rect box{.left = r[1], .top = r[2], .right = r[1] + r[3], .bottom = r[2] + r[4]};
  const float hw = r[3] / 2 * s, hh = r[4] / 2 * s;
  const auto color = r.subspan<5, 4>();
  const auto rounded = [&](float radius) { return std::min({radius * s, hw, hh}); };
  switch (operation(r[0])) {
  case rect:
    quad(placement, box, 1, color, {fillMode}, {hw, hh, rounded(r[9])}, {0, 0, 1, 1});
    break;
  case ring:
    quad(placement, box, 1, color, {ringMode}, {hw, hh, rounded(r[9]), r[10] * s}, {0, 0, 1, 1});
    break;
  case gradient: {
    const float alpha = r[12] == 0 ? 1e-6F : r[12];
    quad(placement, box, 1, color, {gradientMode, r[9] / alpha, r[10] / alpha, r[11] / alpha},
         {hw, hh, rounded(r[13]), r[12] * placement.alpha}, {0, 0, 1, 1});
    break;
  }
  case glyph:
    quad(placement, box, 0, color, {glyphMode, 0, r[14] * s, r[15]}, {}, {r[9], r[10], r[11], r[12]});
    break;
  default:
    skipped_++;
  }
}

void Compositor::quad(const Placement &m, Rect box, float padding, std::span<const float, 4> color,
                      std::array<float, 4> params, std::array<float, 4> shape, std::array<float, 4> uv) {
  if (m.scale == 0 || color[3] * m.alpha <= 0)
    return;
  const float pad = padding / m.scale;
  const Rect outer{
      .left = box.left - pad, .top = box.top - pad, .right = box.right + pad, .bottom = box.bottom + pad};
  const Rect seen = bounds(m, outer);
  if (seen.right <= clip_.left || seen.left >= clip_.right || seen.bottom <= clip_.top || seen.top >= clip_.bottom)
    return;
  if (pending_ == maximumQuads)
    flush();
  float *out = &vertices_[pending_ * 4 * floats];
  const float middleX = (box.left + box.right) / 2, middleY = (box.top + box.bottom) / 2;
  for (const bool down : {false, true})
    for (const bool across : {false, true}) {
      const float x = across ? outer.right : outer.left, y = down ? outer.bottom : outer.top;
      *out++ = (m.a * x) + (m.c * y) + m.x;
      *out++ = (m.b * x) + (m.d * y) + m.y;
      *out++ = across ? uv[2] : uv[0];
      *out++ = down ? uv[3] : uv[1];
      for (const float channel : color)
        *out++ = channel * m.alpha;
      out = std::ranges::copy(params, out).out;
      out = std::ranges::copy(shape, out).out;
      *out++ = (x - middleX) * m.scale;
      *out++ = (y - middleY) * m.scale;
    }
  pending_++;
}

void Compositor::clip(Rect rect) {
  if (rect == clip_)
    return;
  flush();
  clip_ = rect;
}

void Compositor::flush() {
  if (pending_ == 0)
    return;
  const int left = static_cast<int>(std::floor(clip_.left));
  const int bottom = height_ - static_cast<int>(std::ceil(clip_.bottom));
  gl::Scissor(left, bottom, static_cast<int>(std::ceil(clip_.right)) - left,
              height_ - static_cast<int>(std::floor(clip_.top)) - bottom);
  gl::BufferData(gl::arrayBuffer, static_cast<std::intptr_t>(pending_ * 4 * floats * sizeof(float)), vertices_.data(),
                 gl::streamDraw);
  gl::DrawElements(gl::triangles, static_cast<int>(pending_ * 6), gl::unsignedShort, nullptr);
  drawn_ += static_cast<std::uint32_t>(pending_);
  draws_++;
  pending_ = 0;
}
} // namespace ludic::compositor
