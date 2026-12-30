#include "include/core/SkPixmap.h"
#include "include/core/SkSurface.h"
#include "renderer.hpp"
#include <iostream>
#include <numbers>
#include <stdexcept>

int main() {
  try {
    lc::SkiaRenderer renderer;
    auto surface = SkSurfaces::Raster(SkImageInfo::MakeN32Premul(32, 32));
    if (!surface)
      throw std::runtime_error("No raster surface");
    std::vector<uint32_t> white(16 * 16, SK_ColorWHITE);
    auto image =
        SkImages::RasterFromPixmapCopy(SkPixmap(SkImageInfo::MakeN32Premul(16, 16), white.data(), 64));
    std::unordered_map<uint32_t, sk_sp<SkImage>> images{{1, image}};
    lc::SkiaList list;
    auto draw = [&](const std::vector<float> &data, const std::vector<uint32_t> &ids, int version = 1) {
      list.submit(version, data, ids, images);
      renderer.draw(surface->getCanvas(), list, 0);
    };
    auto pixel = [&](int x, int y) {
      SkPixmap pixels;
      if (!surface->peekPixels(&pixels))
        throw std::runtime_error("No pixels");
      return pixels.getColor(x, y);
    };
    auto check = [](bool ok) {
      if (!ok)
        throw std::runtime_error("Skia command pixel mismatch");
    };
    for (int op = 0; op <= 6; ++op) {
      surface->getCanvas()->clear(SK_ColorTRANSPARENT);
      std::vector<float> cmd(24);
      cmd[0] = op;
      auto *p = cmd.data() + 1;
      p[2] = p[3] = 16;
      p[4] = p[7] = 1;
      if (op == 1) {
        p[8] = 2;
        p[9] = 2;
      }
      if (op == 2) {
        p[10] = p[11] = 1;
      }
      if (op == 3 || op == 4) {
        p[10] = p[11] = 1;
        p[13] = op == 4 ? 4 : 0;
      }
      if (op == 5) {
        p[0] = p[1] = p[2] = p[3] = 8;
        p[8] = 3;
      }
      if (op == 6) {
        p[0] = 1;
        p[1] = p[3] = 8;
        p[2] = 15;
        p[8] = 2;
      }
      draw(cmd, {1});
      if (op == 1) {
        check(SkColorGetR(pixel(1, 8)) > 200);
        check(SkColorGetA(pixel(8, 8)) == 0);
      } else if (op == 2) {
        check(SkColorGetR(pixel(8, 1)) > 200);
        check(SkColorGetB(pixel(8, 14)) > 200);
      } else
        check(SkColorGetR(pixel(8, 8)) > 200);
      check(SkColorGetA(pixel(24, 24)) == 0);
    }
    surface->getCanvas()->clear(SK_ColorTRANSPARENT);
    std::vector<float> clipped(48);
    clipped[0] = 7;
    clipped[1] = 1;
    clipped[2] = clipped[3] = 5;
    clipped[4] = clipped[5] = 10;
    clipped[24] = 0;
    clipped[27] = clipped[28] = 32;
    clipped[29] = clipped[32] = 1;
    draw(clipped, {});
    check(SkColorGetR(pixel(8, 8)) > 200);
    check(SkColorGetA(pixel(2, 2)) == 0);
    // A rejected frame must not leave its clip/save stack on the caller's canvas.
    const auto saves = surface->getCanvas()->getSaveCount();
    auto rejected = clipped;
    rejected[24] = 3; // Image command, but no resource table entry.
    bool threw = false;
    try {
      draw(rejected, {});
    } catch (const std::runtime_error &) {
      threw = true;
    }
    if (!threw || surface->getCanvas()->getSaveCount() != saves)
      throw std::runtime_error("Rejected frame leaked canvas state");
    std::vector<float> next(clipped.begin() + 24, clipped.end());
    draw(next, {});
    check(SkColorGetR(pixel(2, 2)) > 200);
    auto append = [](std::vector<float> &data, std::initializer_list<float> record) {
      auto end = data.size() + 24;
      data.insert(data.end(), record);
      data.resize(end);
    };
    auto canvas = surface->getCanvas();
    canvas->clear(SK_ColorTRANSPARENT);
    std::vector<float> transform;
    append(transform, {9, 1, 4, 5, 8, 8, .5f, .5f, 1, 3, 1, 2, 1, std::numbers::pi_v<float> / 2});
    append(transform, {0, 4, 4, 2, 3, 1, 0, 0, 1});
    append(transform, {11});
    draw(transform, {}, 2);
    check(SkColorGetR(pixel(9, 12)) > 200 && !pixel(5, 5));
    transform.resize(24);
    transform[0] = 10;
    transform[2] += 10;
    canvas->clear(SK_ColorTRANSPARENT);
    draw(transform, {}, 2);
    check(SkColorGetR(pixel(19, 12)) > 200 && !pixel(9, 12));
    canvas->clear(SK_ColorTRANSPARENT);
    // One translucent arc under fractional layer placement, then retained and rotated.
    std::vector<float> arc;
    append(arc, {9, 7, .25f, .5f, 32, 32, .5f, .5f, 1, 0, 0, 1, 1});
    append(arc, {1, 0, 0, 32, 32, .5f, 0, 0, .5f, 16, 4, 0, -90, 90});
    append(arc, {11});
    draw(arc, {}, 2);
    auto half = [&](int x, int y) {
      const auto a = SkColorGetA(pixel(x, y));
      check(a >= 127 && a <= 129);
    };
    half(16, 2);
    half(26, 6);
    half(30, 16);
    check(!pixel(16, 30));
    canvas->clear(SK_ColorTRANSPARENT);
    arc.resize(24);
    arc[0] = 10;
    arc[13] = std::numbers::pi_v<float> / 2;
    draw(arc, {}, 2);
    half(30, 16);
    half(26, 26);
    half(16, 30);
    check(!pixel(16, 2));
    canvas->clear(SK_ColorTRANSPARENT);
    // Reset the local clip; neither the parent clip nor rounded layer bounds may be reset.
    std::vector<float> group;
    append(group, {7, 1, 0, 0, 32, 14});
    append(group, {9, 1, 4, 4, 16, 16, 0, 0, .5f, 0, 0, 1, 1, 0, 6, 1});
    append(group, {7, 1, 0, 0, 1, 1});
    append(group, {7, 0});
    for (int i = 0; i < 2; i++)
      append(group, {0, 0, 0, 24, 24, 1, 0, 0, 1});
    append(group, {11});
    append(group, {0, 24, 0, 8, 32, 0, 1, 0, 1});
    draw(group, {}, 2);
    const auto alpha = SkColorGetA(pixel(12, 10));
    check(alpha >= 127 && alpha <= 129);
    check(!pixel(4, 4) && !pixel(12, 16) && !pixel(21, 10));
    check(SkColorGetG(pixel(28, 10)) > 200 && !pixel(28, 16));
    // A queued submission may be replaced before presentation, after releasing
    // the producer's registration. Drawing the retained frame twice is safe.
    std::vector<float> queued;
    append(queued, {9, 1, 0, 0, 8, 8, 0, 0, 1, 0, 0, 1, 1});
    append(queued, {9, 2, 2, 3, 8, 8, 0, 0, 1, 0, 0, 1, 1});
    append(queued, {3, 0, 0, 8, 8, 1, 0, 0, 1, 0, 0, 1, 1, 0});
    append(queued, {11});
    append(queued, {11});
    list.submit(2, queued, {1}, images);
    images.clear();
    image.reset();
    queued.resize(24);
    queued[0] = 10;
    queued[2] = 10;
    list.submit(2, queued, {}, images);
    for (int i = 0; i < 2; i++) {
      canvas->clear(SK_ColorTRANSPARENT);
      renderer.draw(canvas, list, 0);
      check(SkColorGetR(pixel(14, 5)) > 200 && !pixel(4, 5));
      check(canvas->getSaveCount() == saves);
    }
    std::cout << "Skia retained layers: transforms, clip, opacity and texture replay passed.\n";
    std::cout << "Skia raster: all eight drawing operations passed pixel checks.\n";
    std::cout << "Skia error recovery: rejected frame restores canvas state.\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
