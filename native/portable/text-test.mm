// Draws the same runs with Skia and with the compositor, and compares the pixels.
//
//   ludic-text-test <EGL library> <OpenGL ES library> [folder for the pictures]
#include "compositor-text.hpp"
#include "compositor/check.hpp"
#include "compositor/glyphs.hpp"
#include "compositor/offscreen.hpp"
#include "include/core/SkCanvas.h"
#include "include/core/SkPaint.h"
#include "include/core/SkSurface.h"
#include <cmath>
#include <fstream>
#include <iostream>
#include <numbers>

namespace {
constexpr int width = 480, height = 96;
using Pixels = std::vector<uint8_t>;
using Tint = std::array<float, 4>;

struct Case {
  const char *name, *text, *font;
  double size;
  float x, y, scale;
  Tint color, behind;
  float turn = 0;
};
constexpr Tint black{0, 0, 0, 1}, white{1, 1, 1, 1}, blue{0.1F, 0.3F, 0.9F, 1}, faint{0.3F, 0.3F, 0.3F, 0.5F};
// Without emoji on a retina window. macOS draws them larger in small text, and shapes them so. Skia takes the
// font at twice the size, and leaves gaps.
constexpr auto cases = std::to_array<Case>({
    {"black on white", "Sphinx of black quartz", "Helvetica", 14, 8, 8, 1, black, white},
    {"white on black", "Sphinx of black quartz", "Helvetica", 14, 8, 8, 1, white, black},
    {"a retina window", "judge my vow, 0123", "Helvetica", 13, 8.5F, 8.25F, 2, black, white},
    {"a color", "Hamburgefonstiv", "Times New Roman", 24, 7.3F, 9.6F, 1, blue, white},
    {"half transparent", "Hamburgefonstiv", "Helvetica", 24, 7.3F, 9.6F, 1, faint, white},
    {"small", "the quick brown fox jumps over", "Menlo", 9, 5.1F, 6, 1, black, white},
    {"other scripts", "Ünïcödé Ελλάδα 漢字 العربية", "Helvetica", 18, 8, 8, 1, white, black},
    {"emoji", "A🙂é👩‍🚀 b", "Helvetica", 24, 8, 8, 1, black, white},
    {"emoji, a quarter on", "🙂👩‍🚀🎉", "Helvetica", 24, 8.25F, 8, 1, black, white},
    {"emoji, half a pixel on", "🙂👩‍🚀🎉", "Helvetica", 24, 8.5F, 8, 1, black, white},
    {"emoji, nearly a pixel on", "🙂👩‍🚀🎉", "Helvetica", 24, 8.8F, 8, 1, black, white},
    {"large", "Qg&", "Helvetica", 60, 8, 2, 1, black, white},
});

lc::TextRequest request(const Case &each) {
  lc::TextRequest result;
  result.text = each.text;
  result.families = {each.font};
  result.size = each.size;
  result.width = std::numeric_limits<double>::infinity();
  return result;
}

Pixels withSkia(const Case &each) {
  const auto info = SkImageInfo::Make(width, height, kRGBA_8888_SkColorType, kPremul_SkAlphaType);
  const auto surface = SkSurfaces::Raster(info);
  auto *canvas = surface->getCanvas();
  canvas->clear(SkColor4f{each.behind[0], each.behind[1], each.behind[2], each.behind[3]});
  canvas->translate(each.x, each.y);
  canvas->rotate(each.turn);
  canvas->scale(each.scale, each.scale);
  SkPaint paint;
  paint.setAntiAlias(true);
  const auto [r, g, b, a] = each.color;
  paint.setColor4f({r / a, g / a, b / a, a});
  lc::shapeText(request(each))->paint(*canvas, paint, paint);
  Pixels result(size_t{width} * height * 4);
  surface->readPixels(info, result.data(), size_t{width} * 4, 0, 0);
  return result;
}

/** One window's compositor, without the window. */
struct Root {
  Pixels shown;
  lc::compositor::GlyphAtlas *atlas = nullptr;
  lc::compositor::CoreTextFonts fonts;
  lc::compositor::Compositor compositor;
  uint64_t sequence = 0;

  Root(const std::string &egl, const std::string &gles) : compositor(open(egl, gles)) {}

  std::unique_ptr<lc::compositor::Painter> open(const std::string &egl, const std::string &gles) {
    auto surface =
        lc::compositor::Offscreen::open(egl, gles, [this](int, int, Pixels &&pixels) { shown = std::move(pixels); });
    lc::compositor::gl::Functions functions;
    if (!surface || !lc::compositor::gl::load(functions, [&](const char *name) { return surface->find(name); }))
      return {};
    auto made = std::make_unique<lc::compositor::GlyphAtlas>(functions);
    atlas = made.get();
    return lc::compositor::GlPainter::create(std::move(surface), functions, std::move(made));
  }

  const Pixels &draw(const Case &each) {
    const auto id = static_cast<uint32_t>(++sequence);
    compositor.receive(lc::compositor::AddText{.id = id, .run = lc::shapeGlyphs(fonts, request(each))->glyphs});
    lc::test::Writer frame;
    const auto &[r, g, b, a] = each.behind;
    frame.write(lc::DrawOp::rect, {0, 0, width, height, r, g, b, a});
    const auto &c = each.color;
    // A layer turns around the origin of the run.
    frame.write(lc::DrawOp::layerOpen, {1, each.x, each.y, width, height, 0, 0, 1, 0, 0, 1, 1,
                                        each.turn * std::numbers::pi_v<float> / 180, 0, 0});
    frame.write(lc::DrawOp::textRun,
                {static_cast<float>(id), 0, 0, each.scale, c[0], c[1], c[2], c[3], c[0], c[1], c[2], c[3]});
    frame.close();
    lc::compositor::Commit commit;
    commit.sequence = sequence;
    commit.size = {.width = width, .height = height, .pixelWidth = width, .pixelHeight = height};
    commit.commands = frame.data;
    compositor.receive(std::move(commit));
    compositor.receive(lc::compositor::Present{0});
    // The picture keeps the run.
    compositor.receive(lc::compositor::ReleaseText{id});
    for (const auto &result : compositor.drain())
      lc::test::expect(!std::holds_alternative<lc::compositor::Refused>(result) &&
                       !std::holds_alternative<lc::compositor::Failed>(result));
    return shown;
  }
};

struct Difference {
  int largest = 0;
  double mean = 0;
  size_t inked = 0;
};
Difference compare(const Pixels &a, const Pixels &b) {
  Difference result;
  if (a.size() != b.size())
    return {.largest = 255, .mean = 255};
  for (size_t at = 0; at < a.size(); at += 4) {
    int worst = 0;
    for (size_t channel = at; channel < at + 4; ++channel)
      worst = std::max(worst, std::abs(int{a[channel]} - int{b[channel]}));
    result.largest = std::max(result.largest, worst);
    result.mean += worst;
    if (!std::equal(a.begin(), a.begin() + 4, a.begin() + static_cast<std::ptrdiff_t>(at)))
      ++result.inked;
  }
  result.mean /= static_cast<double>(std::max(result.inked, size_t{1}));
  return result;
}

void save(const std::string &path, const Pixels &pixels) {
  std::ofstream file(path, std::ios::binary);
  file << "P6 " << width << ' ' << height << " 255\n";
  for (size_t at = 0; at < pixels.size(); at += 4)
    file.write(reinterpret_cast<const char *>(&pixels[at]), 3);
}
} // namespace

int main(int argc, char **argv) try {
  if (argc < 3)
    return 2;
  @autoreleasepool {
    Root root(argv[1], argv[2]);
    lc::test::expect(root.atlas != nullptr);
    if (root.atlas == nullptr)
      return 1;
    for (const auto &each : cases) {
      const auto expected = withSkia(each);
      const auto &drawn = root.draw(each);
      const auto found = compare(expected, drawn);
      std::cout << each.name << ": largest " << found.largest << ", mean " << found.mean << " of " << found.inked
                << " pixels\n";
      lc::test::expect(found.inked > 50 && found.largest <= 1);
      if (argc > 3) {
        save(std::string(argv[3]) + "/" + each.name + " skia.ppm", expected);
        save(std::string(argv[3]) + "/" + each.name + " compositor.ppm", drawn);
      }
    }
    // Turned text is filtered, and so never the same. It still has to be at the same place: Skia's own text
    // differs more from itself a pixel away.
    auto turned = cases.front();
    turned.y = 30;
    turned.turn = 10;
    const auto expected = withSkia(turned);
    const auto found = compare(expected, root.draw(turned));
    ++turned.x;
    const auto beside = compare(expected, withSkia(turned));
    std::cout << "turned: mean " << found.mean << ", a pixel beside it " << beside.mean << '\n';
    lc::test::expect(found.inked > 50 && found.mean < beside.mean / 2);
    lc::test::expect(root.atlas->pages() == 1);
  }
  return lc::test::failures == 0 ? 0 : 1;
} catch (const std::exception &error) {
  std::cerr << error.what() << '\n';
  return 1;
}
