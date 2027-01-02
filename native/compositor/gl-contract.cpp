// Draws with a real OpenGL ES library and checks the pixels.
//
//   gl-contract <EGL library> [OpenGL ES library]
#include "check.hpp"
#include "executor.hpp"
#include "glyphs.hpp"
#include "offscreen.hpp"

#include <array>
#include <atomic>
#include <cmath>
#include <mutex>
#include <numbers>
#include <span>

namespace {
using namespace lc::compositor;
using lc::DrawOp;
using lc::test::expect;
using lc::test::Writer;
using lc::engine::motion::Spec;
using lc::engine::motion::SpringSpec;

std::string eglLibrary, glesLibrary;

/** Every name the painter makes, it must delete. */
std::atomic<int> live = 0;
gl::Functions real;
std::once_flag loaded;
template <auto Member> void make(int count, unsigned *names) {
  live += count;
  (real.*Member)(count, names);
}
template <auto Member> void drop(int count, const unsigned *names) {
  live -= count;
  (real.*Member)(count, names);
}

struct Picture {
  int width = 0;
  std::vector<std::uint8_t> pixels;
  [[nodiscard]] std::array<int, 4> at(int x, int y) const {
    std::array<int, 4> color{};
    std::ranges::copy(std::span(pixels).subspan(static_cast<std::size_t>((y * width) + x) * 4, 4), color.begin());
    return color;
  }
};

std::unique_ptr<Painter> openPainter(Picture &picture) {
  auto surface = Offscreen::open(eglLibrary, glesLibrary,
                                 [&picture](int width, int, std::vector<std::uint8_t> &&pixels) {
                                   picture.width = width;
                                   picture.pixels = std::move(pixels);
                                 });
  if (!surface)
    return {};
  bool complete = true;
  std::call_once(loaded, [&] { complete = gl::load(real, [&](const char *name) { return surface->find(name); }); });
  if (!complete)
    return {};
  gl::Functions functions = real;
  functions.GenTextures = make<&gl::Functions::GenTextures>;
  functions.GenBuffers = make<&gl::Functions::GenBuffers>;
  functions.GenFramebuffers = make<&gl::Functions::GenFramebuffers>;
  functions.DeleteTextures = drop<&gl::Functions::DeleteTextures>;
  functions.DeleteBuffers = drop<&gl::Functions::DeleteBuffers>;
  functions.DeleteFramebuffers = drop<&gl::Functions::DeleteFramebuffers>;
  return GlPainter::create(std::move(surface), functions, std::make_unique<GlyphAtlas>(functions));
}

using Color = std::array<int, 4>;
constexpr Color clear{0, 0, 0, 0}, white{255, 255, 255, 255}, red{255, 0, 0, 255}, blue{0, 0, 255, 255};
bool near(const Color &a, const Color &b, int by = 1) {
  return std::ranges::equal(a, b, [by](int x, int y) { return std::abs(x - y) <= by; });
}

struct Root {
  Picture picture;
  Compositor compositor{openPainter(picture)};
  std::uint64_t sequence = 0;

  /** Draws a frame that stands alone on a 100 by 100 surface. */
  const Picture &show(const Writer &frame, std::vector<std::uint32_t> images = {}, double time = 0) {
    Commit commit;
    commit.sequence = ++sequence;
    commit.size = {.width = 100, .height = 100, .pixelWidth = 100, .pixelHeight = 100};
    commit.commands = frame.data;
    commit.images = std::move(images);
    compositor.receive(std::move(commit));
    return present(time);
  }
  const Picture &present(double time) {
    compositor.receive(Present{time});
    for (const auto &result : compositor.drain())
      expect(!std::holds_alternative<Refused>(result) && !std::holds_alternative<Failed>(result));
    return picture;
  }
  /** One color, in a 2 by 2 image. */
  void image(std::uint32_t id, std::array<std::uint8_t, 4> color) {
    AddImage image{.id = id, .width = 2, .height = 2, .pixels = {}};
    for (int pixel = 0; pixel < 4; pixel++)
      image.pixels.insert(image.pixels.end(), color.begin(), color.end());
    compositor.receive(std::move(image));
  }
};

/** A layer's header, with what these tests change. */
struct Layer {
  float x = 0, y = 0, w = 100, h = 100;
  float opacity = 1, scaleX = 1, scaleY = 1, rotation = 0, radius = 0;
  bool clip = false;
};
Writer &open(Writer &frame, float id, const Layer &l) {
  return frame.write(DrawOp::layerOpen, {id, l.x, l.y, l.w, l.h, 0.5F, 0.5F, l.opacity, 0, 0, l.scaleX, l.scaleY,
                                         l.rotation, l.radius, l.clip ? 1.0F : 0.0F});
}
Writer &box(Writer &frame, float x, float y, float w, float h, std::array<float, 4> c = {1, 1, 1, 1}) {
  return frame.write(DrawOp::rect, {x, y, w, h, c[0], c[1], c[2], c[3]});
}

/** Before anything else. Some copies of ANGLE accept every call and return an empty picture. */
bool drawsAtAll() {
  Root root;
  Writer frame;
  const auto &picture = root.show(box(frame, 10, 10, 30, 30, {1, 0, 0, 1}));
  if (picture.pixels.empty() || picture.at(20, 20) != red || picture.at(60, 60) != clear) {
    std::fputs("This graphics library does not draw.\n", stderr);
    return false;
  }
  return true;
}

void shapes(Root &root) {
  Writer frame;
  // A square's corner is full, a rounded one's is not. The top of the picture comes first.
  box(frame, 10, 10, 20, 20);
  frame.write(DrawOp::rect, {40, 10, 20, 20, 1, 1, 1, 1, 10});
  frame.write(DrawOp::ring, {70, 10, 20, 20, 1, 0, 0, 1, 0, 3});
  frame.write(DrawOp::gradient, {10, 40, 20, 20, 1, 0, 0, 1, 0, 0, 1, 1, 0});
  frame.write(DrawOp::line, {45, 50, 60, 50, 1, 1, 1, 1, 6});
  frame.write(DrawOp::glow, {80, 50, 10, 10, 1, 1, 1, 1, 3, 0, 0, 1});
  // A quarter of a circle from three o'clock to six, and a box with one scooped corner.
  frame.write(DrawOp::ring, {10, 70, 20, 20, 0, 0, 1, 1, 10, 4, 0, 0, 90});
  frame.write(DrawOp::rect, {40, 70, 20, 20, 1, 1, 1, 1, 0, 0, 4097, 8, 0, 0, 0});
  const auto &p = root.show(frame);
  expect(p.at(10, 10) == white && p.at(29, 29) == white && p.at(30, 20) == clear && p.at(20, 30) == clear);
  expect(p.at(50, 20) == white && p.at(40, 10) == clear && near(p.at(50, 10), white, 5));
  expect(p.at(71, 20) == red && p.at(80, 20) == clear);
  expect(p.at(20, 40)[0] > 240 && p.at(20, 59)[2] > 240 && std::abs(p.at(20, 50)[0] - 128) < 10);
  expect(p.at(52, 50) == white && p.at(43, 50) == white && p.at(52, 56) == clear && p.at(42, 47)[3] < 128);
  expect(p.at(80, 50)[3] > 220 && p.at(85, 50)[3] < 140 && p.at(91, 50) == clear);
  expect(p.at(26, 86) == blue && p.at(14, 74) == clear && p.at(20, 80) == clear);
  expect(p.at(41, 71) == clear && p.at(58, 71) == white && p.at(50, 80) == white);
  // A dash moves with time.
  Writer dashes;
  dashes.write(DrawOp::line, {10, 50, 90, 50, 1, 1, 1, 1, 6, 20, 10});
  const auto before = root.show(dashes);
  expect(before.at(15, 50) == white && before.at(25, 50) == clear);
  expect(root.compositor.due());
  const auto &after = root.present(1000);
  expect(after.at(25, 50) == white);
}

void images(Root &root) {
  Writer frame;
  std::vector<std::uint32_t> ids;
  // Six atlases in one picture, and images between them. A distance above one half is inside the glyph.
  for (std::uint32_t index = 0; index < 6; index++) {
    const auto x = static_cast<float>(index) * 16;
    root.image(index + 1, {255, 255, 255, 255});
    root.image(index + 11, {static_cast<std::uint8_t>(40 * index), 0, 0, 255});
    ids.insert(ids.end(), {index + 1, index + 11});
    const auto slot = static_cast<float>(index) * 2;
    frame.write(DrawOp::glyph, {x, 0, 10, 10, 1, 1, 1, 1, 0, 0, 1, 1, slot, 4});
    frame.write(DrawOp::image, {x, 20, 10, 10, 1, 1, 1, 1, 0, 0, 1, 1, slot + 1});
  }
  const auto &p = root.show(frame, ids);
  for (int index = 0; index < 6; index++) {
    expect(p.at((index * 16) + 5, 5) == white);
    expect(p.at((index * 16) + 5, 25) == Color{40 * index, 0, 0, 255});
  }
  // A picture keeps its image after the release, and a new image under the same id is another one.
  for (std::uint32_t id = 1; id <= 16; id++)
    root.compositor.receive(ReleaseImage{id});
  root.image(12, {0, 255, 0, 255});
  expect(root.present(1).at(21, 25) == Color{40, 0, 0, 255});
}

/** A browser uploads a decoded image itself and hands over the texture. */
void adoptsATexture(Root &root) {
  const auto filled = [] {
    unsigned name = 0;
    make<&gl::Functions::GenTextures>(1, &name);
    real.ActiveTexture(gl::texture0);
    real.BindTexture(gl::texture2d, name);
    constexpr std::array<std::uint8_t, 4> pixel{255, 0, 0, 255};
    real.TexImage2D(gl::texture2d, 0, static_cast<int>(gl::rgba), 1, 1, 0, gl::rgba, gl::unsignedByte, pixel.data());
    real.TexParameteri(gl::texture2d, gl::minFilter, gl::linear);
    return name;
  };
  root.show({});
  const int before = live;
  root.compositor.receive(AddImage{.id = 1, .width = 1, .height = 1, .pixels = {}, .texture = filled()});
  Writer frame;
  frame.write(DrawOp::image, {10, 10, 20, 20, 1, 1, 1, 1, 0, 0, 1, 1, 0});
  expect(root.show(frame, {1}).at(20, 20) == red && live == before + 1);
  // It lives as long as the picture that shows it, and one that cannot be used is freed at once.
  root.compositor.receive(ReleaseImage{1});
  root.compositor.receive(AddImage{.id = 2, .width = 0, .height = 1, .pixels = {}, .texture = filled()});
  expect(live == before + 1);
  root.show({});
  expect(live == before);
}

/** Overlapping shapes fade as one, at any depth. */
void groups(Root &root) {
  Writer frame;
  open(frame, 1, {.opacity = 0.5F});
  box(frame, 10, 10, 30, 30);
  box(frame, 20, 20, 30, 30);
  open(frame, 2, {.opacity = 0.5F});
  box(frame, 60, 10, 20, 20, {1, 0, 0, 1});
  box(frame, 70, 10, 20, 20, {0, 0, 1, 1});
  frame.close().close();
  // Drawn after the groups, so on the surface itself.
  box(frame, 0, 90, 100, 10);
  const Color half{128, 128, 128, 128};
  const auto &p = root.show(frame);
  expect(near(p.at(15, 15), half) && near(p.at(30, 30), half) && near(p.at(45, 45), half));
  expect(near(p.at(65, 15), {64, 0, 0, 64}) && near(p.at(75, 15), {0, 0, 64, 64}));
  expect(p.at(50, 95) == white && p.at(95, 50) == clear);
}

void clips(Root &root) {
  Writer frame;
  // Rounded, with its content scrolled past it.
  open(frame, 1, {.x = 10, .y = 10, .w = 30, .h = 30, .radius = 15, .clip = true});
  box(frame, -50, -50, 200, 200);
  frame.close();
  // Square, with a clip command inside that ends.
  open(frame, 2, {.x = 60, .y = 10, .w = 30, .h = 30, .clip = true});
  frame.write(DrawOp::clip, {1, 0, 0, 10, 10});
  box(frame, -50, -50, 200, 200, {1, 0, 0, 1});
  frame.write(DrawOp::clip);
  box(frame, 20, 20, 200, 200);
  frame.close();
  // A square turned by an eighth: a diamond about 42 wide.
  open(frame, 3, {.x = 35, .y = 55, .w = 30, .h = 30, .rotation = std::numbers::pi_v<float> / 4, .clip = true});
  box(frame, -50, -50, 200, 200);
  frame.close();
  const auto &p = root.show(frame);
  expect(p.at(25, 25) == white && p.at(11, 11) == clear && p.at(25, 11) == white && p.at(25, 9) == clear);
  expect(p.at(65, 15) == red && p.at(75, 15) == clear && p.at(85, 35) == white && p.at(91, 35) == clear);
  expect(p.at(50, 70) == white && p.at(50, 51) == white && p.at(31, 70) == white);
  expect(p.at(36, 56) == clear && p.at(64, 84) == clear);
}

/** A clip command turns with its layer, whether or not the layer clips too. */
void turnedClips(Root &root) {
  Writer frame;
  // The layer's middle is at (50, 50). The clip is a diamond about 28 wide around it.
  open(frame, 1, {.w = 100, .h = 100, .rotation = std::numbers::pi_v<float> / 4});
  frame.write(DrawOp::clip, {1, 40, 40, 20, 20});
  box(frame, 0, 0, 100, 100, {1, 0, 0, 1});
  // A layer inside is cut as well. Its own clip, a strip, cuts further.
  open(frame, 2, {.w = 100, .h = 100});
  frame.write(DrawOp::clip, {1, 0, 48, 100, 4});
  box(frame, 0, 0, 100, 100);
  frame.close();
  // The next command replaces the clip, and the last one ends it.
  frame.write(DrawOp::clip, {1, 0, 0, 10, 10});
  box(frame, 0, 0, 100, 100);
  frame.write(DrawOp::clip);
  box(frame, 90, 90, 10, 10);
  frame.close();
  const auto &p = root.show(frame);
  expect(p.at(50, 40) == red && p.at(40, 50) == red && p.at(50, 50) == white);
  // Inside the upright box around the diamond, but outside the diamond.
  expect(p.at(39, 39) == clear && p.at(60, 39) == clear && p.at(39, 60) == clear && p.at(60, 60) == clear);
  // Half a pixel past its upper corner, where the soft edge has ended.
  expect(p.at(50, 35) == clear && p.at(50, 37) == red);
  // The strip runs from the top left to the bottom right, and only inside the diamond.
  expect(p.at(45, 45) == white && p.at(54, 54) == white && p.at(35, 35) == clear);
  // The corners of the layer: its first is straight up, its last straight down and off the surface.
  expect(p.at(50, 30) == clear);
}

/** Layers turn and scale about their anchor, and the surface may have more pixels than units. */
void placement(Root &root) {
  Writer frame;
  open(frame, 1, {.x = 10, .y = 20, .w = 40, .h = 20, .scaleX = 0.5F, .rotation = std::numbers::pi_v<float> / 2});
  box(frame, 0, 0, 40, 10);
  frame.close();
  // The box turns about (30, 30). Its upper half becomes the right one.
  const auto turned = root.show(frame);
  expect(turned.at(35, 25) == white && turned.at(35, 35) == white && turned.at(25, 30) == clear);
  expect(turned.at(35, 18) == clear && turned.at(35, 42) == clear);
  Commit commit;
  commit.sequence = ++root.sequence;
  commit.size = {.width = 50, .height = 50, .pixelWidth = 100, .pixelHeight = 100};
  Writer dense;
  commit.commands = box(dense, 10, 10, 10, 10).data;
  root.compositor.receive(std::move(commit));
  const auto &p = root.present(0);
  expect(p.at(20, 20) == white && p.at(39, 39) == white && p.at(19, 20) == clear && p.at(40, 39) == clear);
}

/** A backdrop with square corners. */
Writer &blur(Writer &frame, float x, float y, float w, float h, float sigma, float opacity = 1) {
  return frame.write(DrawOp::backdrop, {x, y, w, h, 0, 0, 0, opacity, sigma, 0, 0, 0, 0, 4096});
}

/** A backdrop blurs what is already drawn, and nothing outside its shape. */
void backdrops(Root &root) {
  const auto halves = [] {
    Writer frame;
    box(frame, 0, 0, 50, 100, {1, 0, 0, 1});
    box(frame, 50, 0, 50, 100, {0, 0, 1, 1});
    return frame;
  };
  // What the shader's seven samples give for the first blue pixel.
  const Color mixed{93, 0, 162, 255};
  const auto sharp = [](const Picture &p) { return p.at(48, 10) == red && p.at(51, 10) == blue; };
  auto plain = halves();
  blur(plain, 20, 20, 60, 60, 4);
  box(plain, 45, 70, 10, 5);
  const auto blurred = root.show(plain);
  expect(near(blurred.at(50, 50), mixed, 4) && blurred.at(45, 50)[2] > 10 && sharp(blurred));
  expect(near(blurred.at(25, 50), red) && near(blurred.at(75, 50), blue) && blurred.at(50, 72) == white);
  // A layer that fades or cuts still sees what is below it.
  for (const auto &layer : {Layer{.opacity = 0.5F}, Layer{.x = 20, .y = 20, .w = 60, .h = 60, .radius = 10, .clip = true}}) {
    auto frame = halves();
    open(frame, 1, layer);
    blur(frame, 20 - layer.x, 20 - layer.y, 60, 60, 4);
    frame.close();
    const auto &p = root.show(frame);
    expect(p.at(45, 50)[2] > 5 && near(p.at(25, 50), red, 2) && sharp(p));
  }
  // The next copy is right too after glyphs, which use another texture.
  root.image(7, {255, 255, 255, 255});
  Writer again;
  box(again, 0, 0, 100, 100, {1, 0, 0, 1});
  blur(again, 10, 10, 20, 20, 4);
  again.write(DrawOp::glyph, {40, 10, 10, 10, 1, 1, 1, 1, 0, 0, 1, 1, 0, 4});
  box(again, 0, 50, 100, 50, {0, 1, 0, 1});
  blur(again, 10, 60, 80, 30, 4);
  again.write(DrawOp::glyph, {60, 10, 10, 10, 1, 1, 1, 1, 0, 0, 1, 1, 0, 4});
  const auto &next = root.show(again, {7});
  expect(near(next.at(50, 75), {0, 255, 0, 255}) && near(next.at(20, 20), red));
  expect(next.at(45, 15) == white && next.at(65, 15) == white);
  // Its copy follows the size of the surface.
  Commit commit;
  commit.sequence = ++root.sequence;
  commit.size = {.width = 100, .height = 100, .pixelWidth = 200, .pixelHeight = 200};
  commit.commands = plain.data;
  root.compositor.receive(std::move(commit));
  const auto &large = root.present(0);
  expect(near(large.at(100, 100), mixed, 4) && large.at(97, 20) == red && large.at(102, 20) == blue);
}

/** An inner glow is brightest at its center, and stays inside its shape. */
void innerGlows(Root &root) {
  Writer frame;
  frame.write(DrawOp::innerGlow, {10, 20, 60, 60, 1, 1, 1, 1, 30, 30, 10, 0, 0, 4096});
  // The next one has another light, and a floor that never fades.
  frame.write(DrawOp::innerGlow, {75, 20, 20, 60, 1, 1, 1, 1, 10, 0, 5, 0.5F, 0, 4096});
  const auto &p = root.show(frame);
  expect(near(p.at(40, 50), white, 3) && std::abs(p.at(50, 50)[3] - 155) < 12 && p.at(67, 50)[3] < 12);
  expect(p.at(5, 50) == clear && p.at(40, 15) == clear && near(p.at(85, 75), {128, 128, 128, 128}, 2));
}

/** Every glyph is a full square of its size, except glyph 0. Glyph 2 is red, whatever color the text has. */
struct Squares final : Font {
  mutable int drawn = 0;
  float side;
  explicit Squares(float size) : side(size) {}
  [[nodiscard]] GlyphPicture draw(std::uint16_t glyph, float scale, float, int) const override {
    drawn++;
    if (glyph == 0)
      return {};
    const int size = static_cast<int>(side * scale);
    GlyphPicture picture{.top = -size, .width = size, .height = size, .colored = glyph == 2, .pixels = {}};
    const std::uint8_t other = glyph == 2 ? 0 : 255;
    for (int pixel = 0; pixel < size * size; pixel++)
      picture.pixels.insert(picture.pixels.end(), {255, other, other, 255});
    return picture;
  }
};

/** Runs that a platform has shaped. */
void textRuns(Root &root) {
  const auto font = std::make_shared<Squares>(10.0F);
  const auto add = [&](std::uint32_t id, std::vector<Glyph> glyphs) {
    Run run;
    run.fragments.push_back({.font = font, .size = 10, .emphasis = false, .glyphs = std::move(glyphs)});
    run.fragments.push_back({.font = font, .size = 10, .emphasis = true, .glyphs = {{.id = 1, .x = 60, .y = 10}}});
    root.compositor.receive(AddText{.id = id, .run = std::make_shared<const Run>(std::move(run))});
  };
  const auto write = [](Writer &frame, float id, float x, float y, float scale = 1, float fragment = 0) {
    frame.write(DrawOp::textRun,
                {id, x, y, scale, 0, 0, 1, 1, 0.5F, 0.5F, 0.5F, 0.5F, fragment == 0 ? 0.0F : 2.0F, fragment});
  };
  add(1, {{.id = 1, .x = 0, .y = 10}, {.id = 0, .x = 20, .y = 10}, {.id = 2, .x = 30, .y = 10}});
  Writer frame;
  write(frame, 1, 10.1F, 10.4F);
  write(frame, 1, 5, 40, 2, 1);
  write(frame, 1, 10, 80, 1, 2);
  const Color half{128, 128, 128, 128};
  const auto &p = root.show(frame);
  // Whole pixels, whatever the position.
  expect(p.at(10, 10) == blue && p.at(19, 19) == blue && p.at(9, 15) == clear && p.at(20, 15) == clear);
  expect(p.at(45, 15) == red && p.at(33, 15) == clear && near(p.at(75, 15), half));
  expect(p.at(5, 40) == blue && p.at(24, 59) == blue && p.at(25, 50) == clear && p.at(75, 50) == red);
  expect(near(p.at(75, 85), half) && p.at(15, 85) == clear);
  // The picture keeps a run that the application has let go, and its glyphs are not drawn again.
  const int drawn = font->drawn;
  root.compositor.receive(ReleaseText{1});
  expect(root.present(1).at(15, 15) == blue && font->drawn == drawn);
  // A turned glyph lies around its own origin: one square right of and above (50, 50), turned by a quarter.
  add(2, {{.id = 1, .x = 50, .y = 50}});
  Writer turned;
  open(turned, 1, {.rotation = std::numbers::pi_v<float> / 2});
  write(turned, 2, 0, 0, 1, 1);
  turned.close();
  const auto &q = root.show(turned);
  expect(near(q.at(55, 55), blue) && q.at(45, 55) == clear && q.at(55, 45) == clear);
  // A glyph that starts far to the left still reaches the picture when its layer is stretched only across.
  Writer stretched;
  open(stretched, 1, {.x = -100, .scaleX = 10, .scaleY = 0.2F});
  write(stretched, 2, 0, 0, 1, 1);
  stretched.close();
  const auto &s = root.show(stretched);
  expect(s.at(20, 49) == blue && s.at(20, 45) == clear && s.at(55, 49) == clear);
  // More sizes than the atlas keeps.
  for (int step = 0; step < 90; step++) {
    Writer many;
    write(many, 2, 0, 0, 20 + (static_cast<float>(step) / 100), 1);
    write(many, 2, -40, -40, 1, 1);
    expect(root.show(many).at(15, 5) == blue);
  }
}

/** A layer can show on a surface of its own, and the picture leaves it out meanwhile. */
void apart(Root &root) {
  Writer frame;
  box(frame, 0, 0, 100, 10, {0, 0, 1, 1});
  open(frame, 1, {.x = 40, .y = 40, .w = 30, .h = 200, .opacity = 0.5F, .scaleX = 0.5F});
  box(frame, 0, 0, 30, 200, {1, 0, 0, 1});
  open(frame, 2, {.x = 10, .y = 10, .w = 10, .h = 10});
  box(frame, 0, 0, 10, 10);
  frame.close().close();
  root.show(frame);
  // Without its placement and opacity, from the part's own corner, with everything inside it.
  root.compositor.receive(Capture{.layer = 1, .x = 5, .y = 5, .width = 20, .height = 20});
  expect(root.compositor.due());
  const auto part = root.picture;
  expect(part.width == 100 && part.at(0, 0) == red && part.at(19, 19) == red && part.at(20, 10) == clear);
  expect(part.at(5, 5) == white && part.at(14, 14) == white && part.at(4, 4) == red);
  // A part that is larger than the picture gets a larger surface, and the picture its own again.
  root.compositor.receive(Capture{.layer = 1, .width = 30, .height = 200, .scale = 2});
  expect(root.picture.width == 100 && root.picture.pixels.size() == std::size_t{100} * 400 * 4);
  expect(root.picture.at(59, 399) == red && root.picture.at(21, 21) == white && root.picture.at(60, 50) == clear);
  root.compositor.receive(Omit{{1}});
  const auto without = root.present(0);
  expect(without.pixels.size() == std::size_t{100} * 100 * 4 && without.at(50, 5) == blue && without.at(55, 60) == clear);
  // What is left out can still be drawn alone, and comes back.
  root.compositor.receive(Capture{.layer = 1, .width = 10, .height = 10});
  expect(root.picture.at(5, 5) == red);
  root.compositor.receive(Omit{});
  expect(near(root.present(0).at(55, 80), {128, 0, 0, 128}));
  // Nothing is drawn for a layer that is gone, or a part without a size.
  const auto last = root.picture.pixels;
  root.compositor.receive(Capture{.layer = 9, .width = 10, .height = 10});
  root.compositor.receive(Capture{.layer = 1});
  expect(root.picture.pixels == last);
}

/** A picture can be drawn once, and the retained one is not disturbed. */
void once(Root &root) {
  Writer frame;
  box(frame, 0, 0, 100, 100, {0, 0, 1, 1});
  root.show(frame);
  const auto tile = [&](int width, int height, float scale) {
    Writer content;
    box(content, 0, 0, 20, 20, {1, 0, 0, 1});
    Sketch sketch;
    sketch.picture.sequence = 1;
    sketch.picture.size = {.width = static_cast<float>(width) / scale,
                           .height = static_cast<float>(height) / scale,
                           .pixelWidth = width,
                           .pixelHeight = height};
    sketch.picture.commands = std::move(content.data);
    return sketch;
  };
  root.compositor.receive(tile(50, 50, 2));
  expect(root.compositor.due());
  // A tile that fits keeps the surface's size, and a larger one grows it until the picture returns.
  expect(root.picture.width == 100 && root.picture.at(38, 38) == red && root.picture.at(45, 45) == clear);
  root.compositor.receive(tile(50, 150, 1));
  expect(root.picture.width == 100 && root.picture.pixels.size() == std::size_t{100} * 150 * 4);
  expect(root.picture.at(18, 18) == red && root.picture.at(30, 120) == clear);
  const auto &shown = root.present(0);
  expect(shown.pixels.size() == std::size_t{100} * 100 * 4 && shown.at(10, 10) == blue && shown.at(90, 90) == blue);
  auto wrong = tile(50, 50, 1);
  wrong.picture.commands.pop_back();
  root.compositor.receive(std::move(wrong));
  const auto results = root.compositor.drain();
  const auto *refused = results.empty() ? nullptr : std::get_if<Refused>(&results.back());
  expect(refused != nullptr && refused->sequence == 0);
}

/** More quads than one batch holds. */
void manyShapes(Root &root) {
  Writer frame;
  for (int index = 0; index < 20'000; index++)
    box(frame, static_cast<float>(index % 100), static_cast<float>(index / 100 % 100), 1, 1);
  const auto &p = root.show(frame);
  expect(std::ranges::all_of(p.pixels, [](std::uint8_t channel) { return channel == 255; }));
}

/** Two roots, each with its context and every picture on a thread of its own. */
void threaded() {
  std::array<Picture, 2> pictures;
  {
    ThreadExecutor first([&] { return openPainter(pictures[0]); });
    ThreadExecutor second([&] { return openPainter(pictures[1]); });
    Writer frame;
    open(frame, 1, {.w = 20, .h = 20, .opacity = 0.5F});
    box(frame, 0, 0, 20, 20);
    box(frame, 0, 0, 20, 20);
    frame.close();
    float target = 60;
    for (auto *executor : {&first, &second}) {
      Commit commit;
      commit.sequence = 1;
      commit.size = {.width = 100, .height = 100, .pixelWidth = 100, .pixelHeight = 100};
      commit.commands = frame.data;
      commit.animations = {{.layer = 1,
                            .property = Property::translateX,
                            .target = target,
                            .spec = Spec{SpringSpec{.response = 300, .dampingFraction = 1}},
                            .from = 0}};
      executor->post(std::move(commit));
      executor->post(Present{60});
      target = 30;
    }
    const Color half{128, 128, 128, 128};
    for (const bool other : {false, true}) {
      const auto &picture = pictures.at(other ? 1 : 0);
      auto &executor = other ? second : first;
      executor.finish();
      expect(picture.at(2, 10) != half && near(picture.at(25, 10), half));
      executor.post(Present{5000});
      executor.finish();
    }
    expect(pictures[0].at(50, 10) == clear && near(pictures[0].at(70, 10), half));
    expect(pictures[1].at(70, 10) == clear && near(pictures[1].at(40, 10), half));
  }
  expect(live == 0);
}
} // namespace

int main(int count, char **arguments) {
  const std::span given(arguments, static_cast<std::size_t>(count));
  if (given.size() < 2) {
    std::fputs("Usage: gl-contract <EGL library> [OpenGL ES library]\n", stderr);
    return 2;
  }
  eglLibrary = given[1];
  glesLibrary = given.back();
  if (!drawsAtAll())
    return 1;
  expect(live == 0);
  for (const auto &test : {shapes, images, adoptsATexture, groups, clips, turnedClips, placement, backdrops, innerGlows,
                           textRuns, apart, once, manyShapes}) {
    {
      Root root;
      test(root);
    }
    expect(live == 0);
  }
  // Whether two threads disturb each other depends on timing.
  for (int turn = 0; turn < 20; turn++)
    threaded();
  if (const auto surface = Offscreen::open(eglLibrary, glesLibrary, {}); surface && lc::test::failures == 0)
    std::printf("OpenGL ES contract passed with %s.\n", surface->renderer().c_str());
  return lc::test::failures == 0 ? 0 : 1;
}
