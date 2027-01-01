#include "include/core/SkPixmap.h"
#include "include/core/SkSurface.h"
#include "renderer.hpp"
#ifdef __APPLE__
#include "include/core/SkString.h"
#include "include/core/SkTypeface.h"
#include "shaped-run.hpp"
#endif
#include <cmath>
#include <iostream>
#include <limits>
#include <numbers>
#include <source_location>
#include <stdexcept>

int main() {
  try {
    lc::SkiaRenderer renderer;
    auto surface = SkSurfaces::Raster(SkImageInfo::MakeN32Premul(32, 32));
    if (!surface)
      throw std::runtime_error("No raster surface");
    std::vector<uint32_t> white(size_t{16} * 16, SK_ColorWHITE);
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
    auto check = [](bool ok, std::source_location where = std::source_location::current()) {
      if (!ok)
        throw std::runtime_error("Renderer assertion failed at line " + std::to_string(where.line()));
    };
    for (int op = 0; op <= 6; ++op) {
      surface->getCanvas()->clear(SK_ColorTRANSPARENT);
      std::vector<float> cmd(24);
      cmd[0] = static_cast<float>(op);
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
    std::vector<float> ellipse(24);
    ellipse[0] = 5;
    ellipse[1] = ellipse[2] = 16.5f;
    ellipse[3] = 12;
    ellipse[4] = 6;
    ellipse[5] = ellipse[8] = ellipse[12] = 1;
    draw(ellipse, {});
    check(SkColorGetA(pixel(16, 16)) == 255);
    check(std::abs(static_cast<int>(SkColorGetA(pixel(22, 16))) - 128) <= 1);
    check(std::abs(static_cast<int>(SkColorGetA(pixel(16, 19))) - 128) <= 1);
    check(SkColorGetA(pixel(26, 21)) == 0);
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
    auto *canvas = surface->getCanvas();
    canvas->clear(SK_ColorTRANSPARENT);
    // A round and a scooped corner, plus an open bottom edge with two flares.
    constexpr float tab = 4096 + 1024 + 32 + 128 + 4;
    std::vector<float> treated;
    append(treated, {9, 3, 0, 0, 32, 32, 0, 0, 1, 0, 0, 1, 1});
    append(treated, {0, 8, 8, 16, 16, 1, 0, 0, 1, 0, 0, tab, 4, 4, 6, 8, 8, 2});
    append(treated, {11});
    draw(treated, {}, 2);
    check(SkColorGetA(pixel(10, 10)) > 230 && !pixel(22, 9));
    check(SkColorGetR(pixel(5, 23)) > 200 && SkColorGetR(pixel(25, 23)) > 200);
    check(!pixel(4, 18) && !pixel(26, 11));
    canvas->clear(SK_ColorTRANSPARENT);
    std::vector<float> moved;
    append(moved, {7, 1, 0, 0, 28, 32});
    append(moved, {10, 3, 4, 0, 32, 32, 0, 0, 1, 0, 0, 1, 1});
    draw(moved, {}, 2);
    check(!pixel(5, 23) && SkColorGetR(pixel(10, 23)) > 200 && !pixel(29, 23));
    canvas->clear(SK_ColorTRANSPARENT);
    std::vector<float> border;
    append(border, {1, 8, 8, 16, 16, 0, 1, 0, 1, 0, 2, tab, 4, 4, 6, 8, 8, 2});
    draw(border, {}, 2);
    check(SkColorGetG(pixel(16, 8)) > 230 && !pixel(16, 23));
    check(SkColorGetG(pixel(6, 23)) > 200 && SkColorGetG(pixel(25, 23)) > 200);
    check(SkColorGetA(pixel(5, 25)) > 40); // Beyond the antialiasing pixel at the open join.
    canvas->clear(SK_ColorTRANSPARENT);
    // The stroke owns both adjoining flares, not the omitted left and top segments.
    std::vector<float> adjacent;
    constexpr float edges = 4096 + 2048 + 256 + 32 + 12;
    append(adjacent, {1, 8, 8, 16, 16, 0, 1, 0, 1, 0, 2, edges, 0, 6, 6, 0, 6, 6});
    draw(adjacent, {}, 2);
    check(SkColorGetA(pixel(7, 21)) > 200 && SkColorGetA(pixel(21, 7)) > 200);
    check(!pixel(8, 15) && !pixel(15, 8));
    canvas->clear(SK_ColorTRANSPARENT);
    std::vector<float> panel;
    constexpr float right = 4096 + 512 + 12 + 192;
    append(panel, {2, 8, 8, 16, 16, 1, 0, 0, 1, 0, 0, 1, 1, 0, right, 4, 6, 4, 8, 0, 8});
    draw(panel, {}, 2);
    check(SkColorGetR(pixel(23, 6)) > 170 && SkColorGetB(pixel(23, 25)) > 170);
    check(SkColorGetB(pixel(23, 6)) == 0 && SkColorGetR(pixel(23, 25)) == 0);
    check(SkColorGetR(pixel(14, 8)) > 240 && SkColorGetB(pixel(14, 23)) > 240);
    check(!pixel(14, 5) && !pixel(14, 26));
    canvas->clear(SK_ColorTRANSPARENT);
    draw(panel, {}, 1);
    check(!pixel(23, 6) && !pixel(23, 25) && SkColorGetA(pixel(8, 8)) > 230);
    const auto original = surface;
    for (float scale : {1.25f, 2.f}) {
      const int size = static_cast<int>(32 * scale);
      surface = SkSurfaces::Raster(SkImageInfo::MakeN32Premul(size, size));
      if (!surface)
        throw std::runtime_error("No scaled raster surface");
      surface->getCanvas()->clear(SK_ColorTRANSPARENT);
      auto scaled = border;
      for (int index : {1, 2, 3, 4, 10, 12, 13, 14, 15, 16, 17})
        scaled[index] *= scale;
      draw(scaled, {}, 2);
      check(SkColorGetG(pixel(int(16 * scale), int(9 * scale))) > 220);
      check(!pixel(static_cast<int>(16 * scale), static_cast<int>(23 * scale)));
      check(SkColorGetG(pixel(int(6 * scale), int(23 * scale))) > 150);
    }
    surface = original;
    std::cout << "Skia surface treatments: corners, flares, stroke, clip and replay passed.\n";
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
    // Draw a real shaped run on the macOS host, with both paints. An independent
    // sample below also exercises command ownership on other raster test builds.
#ifdef __APPLE__
    {
      lc::TextRequest paragraph;
      paragraph.size = 12;
      paragraph.text = "A🙂e\u0301 abc def ghij";
      paragraph.width = 58;
      paragraph.selection = true;
      paragraph.spans = {{{{"Helvetica"}, 18, 1, 0.1, 0}, 0, 2},
                         {{{"Courier"}, 14, 1, 0, 0}, 2, 4},
                         {{{"Helvetica"}, 16, 1, 0, 0}, 4, 18}};
      const auto wrapped = lc::shapeText(paragraph);
      const auto offsets = wrapped->carets();
      check(offsets.size() == 19 && offsets[1] == offsets[2] && offsets[3] == offsets[4]);
      check(wrapped->range(0, 18).size() >= 2);
      check(wrapped->fragments.front().size == 18 && wrapped->fragments.back().line > 0);
      check(std::ranges::any_of(wrapped->fragments, [](const auto &part) {
        return part.span == 1 && part.size == 14;
      }));
      paragraph.selection = false;
      paragraph.maxLines = 1;
      paragraph.ellipsis = true;
      const auto clipped = lc::shapeText(paragraph);
      check(clipped->height == 18 && clipped->width <= paragraph.width && !clipped->fragments.empty());
      paragraph.width = 300;
      paragraph.text = "ABC";
      const auto tracked = lc::shapeText(paragraph);
      paragraph.spans.front().tracking = 0;
      const auto plain = lc::shapeText(paragraph);
      check(tracked->width > plain->width);
      paragraph.padding.push_back({0, 2, 0, 4});
      const auto padded = lc::shapeText(paragraph);
      check(std::abs(padded->width - plain->width - 8) < 0.01);
      // As in the atlas, padding stays beside drawn characters and a later span replaces earlier room.
      const auto extra = [&](const char *text, std::vector<lc::TextPadding> pads) {
        paragraph.text = text;
        paragraph.padding.clear();
        const auto bare = lc::shapeText(paragraph)->width;
        paragraph.padding = std::move(pads);
        return static_cast<double>(lc::shapeText(paragraph)->width - bare);
      };
      const auto near = [](double value, double expected) { return std::abs(value - expected) < 0.01; };
      paragraph.rich = true;
      check(near(extra("**A**", {{0, 5, 0, 4}}), 8));
      paragraph.rich = false;
      check(near(extra("A\u200B", {{0, 2, 0, 4}}), 8));
      check(near(extra("\u200BA", {{0, 2, 0, 4}}), 8));
      check(near(extra("AB\u200B", {{2, 3, 0, 4}}), 0));
      check(near(extra("ABCD", {{0, 2, 0, 4}, {0, 2, 1, 2}}), 4));
      check(near(extra("ABCD", {{0, 4, 0, 4}, {1, 2, 1, 3}}), 14));
      check(near(extra("ABCD", {{1, 2, 0, 3}, {0, 4, 1, 4}}), 8));
    }
    // A system-only cascade cannot satisfy both orders for the same text.
    // Inspect the glyph IDs and faces retained for Skia, not just the advances.
    auto checkCascade = [](const char *first, const char *second) {
      lc::TextRequest mixed;
      mixed.text = "🙂A";
      mixed.width = 200;
      mixed.families = {"AppleColorEmoji", "LudicMissingFont", first, second};
      const auto run = lc::shapeText(mixed);
      const auto &spans = dynamic_cast<const lc::ShapedRun &>(*run).glyphs;
      if (spans.size() != 2 || spans.front().font.unicharToGlyph('A'))
        throw std::runtime_error("Expected separate emoji and Latin runs");
      auto verify = [](const lc::Glyphs &span, SkUnichar character, const char *expected) {
        SkString name;
        auto glyph = span.font.unicharToGlyph(character);
        if (!span.font.getTypeface()->getPostScriptName(&name) || !name.equals(expected) || !glyph ||
            span.ids.size() != 1 || span.ids.front() != glyph)
          throw std::runtime_error(std::string("Expected glyph from ") + expected + ", got " + name.c_str());
      };
      verify(spans.front(), 0x1F642, "AppleColorEmoji");
      verify(spans.back(), 'A', first);
    };
    checkCascade("Menlo-Regular", "Monaco");
    checkCascade("Monaco", "Menlo-Regular");

    // Letter spacing must not restore pair kerning. Inspect the actual
    // retained glyph positions as well as layout and selection metrics.
    lc::TextRequest pair;
    pair.text = "AV";
    pair.families = {"TimesNewRomanPSMT"};
    pair.size = 64;
    pair.width = 400;
    pair.selection = true;
    const auto kerned = lc::shapeText(pair);
    pair.kerning = false;
    const auto plain = lc::shapeText(pair);
    if (plain->width <= kerned->width + 0.1f)
      throw std::runtime_error("Expected a kerned AV pair");
    auto secondGlyphX = [](const lc::RunPtr &run) {
      return dynamic_cast<const lc::ShapedRun &>(*run).glyphs.back().positions.back().x();
    };
    for (double gap : {4., -2.}) {
      pair.tracking = gap / pair.size;
      pair.kerning = true;
      const auto spaced = lc::shapeText(pair);
      pair.kerning = false;
      const auto unkerned = lc::shapeText(pair);
      if (std::abs(unkerned->width - plain->width - 2 * gap) > 0.01 ||
          std::abs(spaced->width - kerned->width - 2 * gap) > 0.01 ||
          std::abs(unkerned->carets().at(1) - plain->carets().at(1) - gap) > 0.01 ||
          std::abs(secondGlyphX(unkerned) - secondGlyphX(plain) - gap) > 0.01)
        throw std::runtime_error("Letter spacing changed pair kerning");
    }
    pair.tracking = 4 / pair.size;
    pair.width = (plain->width + kerned->width) / 2 + 8;
    check(lc::shapeText(pair)->height == 2 * pair.size);
    pair.kerning = true;
    check(lc::shapeText(pair)->height == pair.size);

    pair.text = "🙂A";
    pair.kerning = false;
    pair.width = 400;
    const auto trackedEmoji = lc::shapeText(pair);
    pair.tracking = 0;
    const auto plainEmoji = lc::shapeText(pair);
    check(trackedEmoji->carets()[0] == trackedEmoji->carets()[1]);
    check(std::abs(trackedEmoji->width - plainEmoji->width - 8) < 0.01);
    check(std::abs(trackedEmoji->carets()[2] - plainEmoji->carets()[2] - 4) < 0.01);

    // Splitting a grapheme between rich text runs must not split its
    // spacing. Core Text may compose the mark or emit a separate glyph.
    auto positions = [](const lc::RunPtr &run) {
      std::vector<float> result;
      for (const auto &span : dynamic_cast<const lc::ShapedRun &>(*run).glyphs)
        for (const auto &point : span.positions)
          result.push_back(point.x());
      return result;
    };
    lc::TextRequest rich;
    rich.families = pair.families;
    rich.size = 32;
    rich.width = 400;
    rich.rich = true;
    rich.text = "xa**\u0301**b";
    const auto before = lc::shapeText(rich);
    const auto untrackedPositions = positions(before);
    check(untrackedPositions.size() >= 3);
    for (double gap : {3., -1.}) {
      rich.tracking = gap / rich.size;
      const auto after = lc::shapeText(rich);
      const auto tracked = positions(after);
      check(tracked.size() == untrackedPositions.size());
      if (std::abs(after->width - before->width - 3 * gap) >= 0.01)
        throw std::runtime_error("Expected three clusters: gap=" + std::to_string(gap) +
                                 ", width change=" + std::to_string(after->width - before->width));
      for (size_t i = 0; i < tracked.size(); ++i) {
        const auto cluster = !i ? 0 : i + 1 == tracked.size() ? 2 : 1;
        if (std::abs(tracked[i] - untrackedPositions[i] - cluster * gap) > 0.01)
          throw std::runtime_error("Tracking split a composed character");
      }
    }

    // A marker wider than the box must not erase fitting glyphs. Exercise
    // fallback on a later line too: its indices refer to the full string.
    for (double gap : {0., 2.}) {
      lc::TextRequest narrow;
      narrow.families = pair.families;
      narrow.size = 32;
      narrow.tracking = gap / narrow.size;
      narrow.width = 400;
      narrow.text = "i";
      const auto fitting = lc::shapeText(narrow);
      const auto glyphs = [](const lc::RunPtr &run) {
        std::vector<SkGlyphID> ids;
        for (const auto &span : dynamic_cast<const lc::ShapedRun &>(*run).glyphs)
          ids.insert(ids.end(), span.ids.begin(), span.ids.end());
        return ids;
      };
      narrow.text = "…";
      check(lc::shapeText(narrow)->width > fitting->width + 1);
      narrow.width = fitting->width + 1;
      narrow.ellipsis = true;
      for (unsigned lines : {1u, 2u}) {
        narrow.maxLines = lines;
        narrow.text = lines == 1 ? "iii" : "\niii";
        const auto clipped = lc::shapeText(narrow);
        if (std::abs(clipped->width - fitting->width) > 0.01 || positions(clipped) != positions(fitting) ||
            glyphs(clipped) != glyphs(fitting))
          throw std::runtime_error("Oversized ellipsis erased fitting text");
      }
    }

    lc::TextRequest words;
    words.families = {"Menlo-Regular"};
    words.size = 24;
    words.width = 400;
    words.text = "a";
    const auto cell = lc::shapeText(words)->width;
    words.text = "a bbbbb";
    words.tracking = -0.4 * cell / words.size;
    words.width = 4.5 * cell;
    const auto compact = lc::shapeText(words);
    check(compact->height == words.size && std::abs(compact->width - 4.2 * cell) < 0.01);
    words.maxLines = 1;
    words.ellipsis = true;
    check(positions(lc::shapeText(words)) == positions(compact));
    words.maxLines = 0;
    words.width = 4.1 * cell;
    check(lc::shapeText(words)->height == 2 * words.size);

    // The breaker must not drop the remainder of a nearly cancelled
    // monospace prefix just because the untracked width is enormous.
    words.text = std::string(10000, 'i');
    words.tracking = (-cell + 0.01) / words.size;
    words.width = 10.005;
    words.maxLines = 1;
    words.ellipsis = false;
    check(positions(lc::shapeText(words)).size() == 1000);

    // Use this host's actual advances. Negative tracking makes the tail
    // contract enough that the whole line fits but its wide prefix does not.
    lc::TextRequest mixed;
    mixed.families = pair.families;
    mixed.size = 32;
    mixed.kerning = false;
    mixed.width = 1000;
    mixed.text = "W";
    const auto wide = lc::shapeText(mixed)->width;
    mixed.text = "i";
    const auto narrow = lc::shapeText(mixed)->width;
    mixed.tracking = -(narrow + (wide - narrow) / 8) / mixed.size;
    mixed.text = "WWWW";
    const auto peak = lc::shapeText(mixed)->width;
    mixed.text += std::string(14, 'i');
    const auto complete = lc::shapeText(mixed);
    mixed.width = complete->width + 1;
    check(peak > mixed.width);
    mixed.maxLines = 1;
    mixed.ellipsis = true;
    check(positions(lc::shapeText(mixed)) == positions(complete));

    // A very narrow suffix makes clusters inside the last word cheap,
    // but wrapping still has to choose an earlier legal word boundary.
    mixed.ellipsis = false;
    mixed.tracking = 0;
    mixed.width = 10000;
    mixed.text = " ";
    const auto space = lc::shapeText(mixed)->width;
    mixed.tracking = (-wide + (wide - space) / 7) / mixed.size;
    mixed.text = "i ";
    for (int i = 0; i < 8; ++i)
      mixed.text += "WWWWWWWWWW ";
    const auto fittingWords = lc::shapeText(mixed);
    mixed.width = fittingWords->width + 0.5;
    for (int i = 8; i < 100; ++i)
      mixed.text += "WWWWWWWWWW ";
    mixed.text += std::string(200, 'i') + std::string(2000, 'W');
    check(positions(lc::shapeText(mixed)) == positions(fittingWords));

    lc::TextRequest request;
    request.text = "A🙂 ";
    request.width = std::numeric_limits<double>::infinity();
    request.size = 12;
    request.selection = true;
    const auto metrics = lc::shapeText(request);
    check(metrics->carets().size() == 5 && metrics->width > 0 && metrics->height == 12);
    check(metrics->carets()[1] == metrics->carets()[2]);
    check(metrics->range(0, 1).at(0)[2] > 0 && metrics->range(1, 1).at(0)[2] == 0);
    request.text = std::string("A\0B", 3);
    check(lc::shapeText(request)->carets().size() == 4);
    request.text = "Hello\r\nworld";
    const auto breaks = lc::shapeText(request);
    check(breaks->height == 24 && breaks->carets().size() == 13);
    request.text = "A\n";
    const auto trailing = lc::shapeText(request);
    check(trailing->height == 24 && trailing->range(2, 2).at(0)[1] == 12);
    request.text = "";
    check(lc::shapeText(request)->carets().size() == 1);
    // Empty rows have no CTLine, but selection geometry still shares
    // the aligned origin of an ordinary line of zero advance.
    for (const auto &align : {"left", "center", "right"}) {
      auto aligned = request;
      aligned.align = align;
      aligned.width = 100;
      const float origin = aligned.align == "left" ? 0.f : aligned.align == "center" ? 50.f : 100.f;
      check(lc::shapeText(aligned)->carets() == std::vector<float>{origin});
      aligned.text = "\nA\n\r\n";
      aligned.tracking = 0.125;
      const auto rows = lc::shapeText(aligned);
      check(rows->lines.size() == 4 && rows->carets().size() == 6);
      for (uint32_t offset : {0u, 3u, 4u, 5u}) {
        check(rows->carets()[offset] == origin);
        check(rows->range(offset, offset).at(0)[0] == origin);
      }
      check(rows->range(5, 5).at(0)[1] == 36);
      const auto inkOrigin = (100 - rows->width) * (origin / 100);
      check(std::abs(rows->carets()[1] - inkOrigin) < 0.01);
      aligned.width = std::numeric_limits<double>::infinity();
      aligned.text = "\n";
      check(lc::shapeText(aligned)->carets() == std::vector<float>({0, 0}));
    }
    // The zero-width space has its own grapheme identity even though
    // it advances by zero points. The next caret follows the painted B.
    for (const auto &alignment : {"left", "center", "right"}) {
      auto coincident = request;
      coincident.text = "A\u200BB";
      coincident.align = alignment;
      coincident.width = 160;
      coincident.kerning = false;
      const auto base = lc::shapeText(coincident);
      const auto beforeTracking = base->carets();
      check(beforeTracking.size() == 4);
      for (double gap : {-1., 3.}) {
        coincident.tracking = gap / coincident.size;
        const auto spaced = lc::shapeText(coincident);
        const auto afterTracking = spaced->carets();
        const auto shift = coincident.align == "left" ? 0 : coincident.align == "center" ? -1.5 : -3;
        for (size_t i = 0; i < 4; ++i)
          check(std::abs(afterTracking.at(i) - beforeTracking[i] - (static_cast<double>(i) + shift) * gap) < 0.01);
        check(std::abs(spaced->range(2, 2).at(0)[0] - afterTracking[2]) < 0.01);
        check(std::abs(spaced->range(1, 2).at(0)[2] - std::abs(gap)) < 0.01);
        check(std::abs(positions(spaced).back() - positions(base).back() - (2 + shift) * gap) < 0.01);
      }
    }
    auto directional = request;
    directional.width = 160;
    directional.text = "\u05D0\u05D1";
    const auto rtlBase = lc::shapeText(directional)->carets();
    directional.tracking = 2 / directional.size;
    const auto rtlTracked = lc::shapeText(directional)->carets();
    for (size_t i = 0; i <= 2; ++i)
      check(std::abs(rtlTracked.at(i) - rtlBase.at(i) - static_cast<double>(2 - i) * 2.) < 0.01);
    directional.text = "A\u05D0\u05D1B";
    const auto splitTracked = lc::shapeText(directional)->carets();
    directional.tracking = 0;
    const auto splitBase = lc::shapeText(directional)->carets();
    check(std::abs(splitTracked.at(2) - splitBase.at(2) - 4) < 0.01);
    directional.text = "a\u0301\U0001F642";
    directional.tracking = 2 / directional.size;
    const auto composed = lc::shapeText(directional)->carets();
    check(composed.size() == 5 && composed[0] == composed[1] && composed[2] == composed[3]);

    request.text = "A**B**";
    request.selection = false;
    request.rich = true;
    const auto run = lc::shapeText(request);
    lc::TextStore store;
    const auto textId = store.add(run);
    std::vector<float> text;
    append(text, {8, static_cast<float>(textId), 2, 3, 1, 1, 0, 0, 1, 0, 1, 0, 1});
    list.submit(1, text, {}, images, store.runs());
    const auto checkColors = [&] {
      canvas->clear(SK_ColorTRANSPARENT);
      renderer.draw(canvas, list, 0);
      bool red = false, green = false;
      for (int y = 0; y < 32; y++)
        for (int x = 0; x < 32; x++) {
          const auto c = pixel(x, y);
          red |= SkColorGetR(c) > 150 && SkColorGetA(c) > 100;
          green |= SkColorGetG(c) > 150 && SkColorGetA(c) > 100;
        }
      check(red && green);
    };
    checkColors();
    request.text = "AB";
    request.rich = false;
    request.spans = {{{{"Helvetica"}, 12, 1, 0, 0}, 0, 1}, {{{"Courier"}, 14, 1, 0, 0}, 1, 2}};
    const auto paragraphId = static_cast<float>(store.add(lc::shapeText(request)));
    text.clear();
    append(text, {8, paragraphId, 2, 3, 1, 1, 0, 0, 1, 1, 0, 0, 1, 2, 1});
    append(text, {8, paragraphId, 2, 3, 1, 0, 1, 0, 1, 0, 1, 0, 1, 2, 2});
    list.submit(2, text, {}, images, store.runs());
    store.clear();
    checkColors();
#endif
    struct Markers : lc::TextRun {
      void paint(SkCanvas &target, const SkPaint &normal, const SkPaint &emphasis, uint32_t) const override {
        target.drawRect(SkRect::MakeXYWH(0, 0, 2, 2), normal);
        target.drawRect(SkRect::MakeXYWH(3, 0, 2, 2), emphasis);
      }
    };
    lc::TextStore registrations;
    auto handle = registrations.add(std::make_shared<Markers>());
    std::vector<float> labels;
    append(labels, {9, 7, 2, 2, 16, 16, 0, 0, 1, 0, 0, 1, 1});
    append(labels, {8, static_cast<float>(handle), 1, 2, 2, 0.5f, 0, 0, 0.5f, 0, 1, 0, 1});
    append(labels, {11});
    list.submit(2, labels, {}, images, registrations.runs());
    registrations.clear();
    labels.resize(24);
    labels[0] = 10;
    labels[2] = 10;
    list.submit(2, labels, {}, images, registrations.runs());
    canvas->clear(SK_ColorTRANSPARENT);
    renderer.draw(canvas, list, 0);
    check(SkColorGetR(pixel(12, 5)) > 200 && SkColorGetA(pixel(12, 5)) >= 127 &&
          SkColorGetA(pixel(12, 5)) <= 129);
    check(SkColorGetG(pixel(18, 5)) > 200 && !pixel(3, 5));
    check(canvas->getSaveCount() == saves);
    std::cout << "Skia text: retained placement, scaling and both colors passed.\n";
    std::cout << "Skia retained layers: transforms, clip, opacity and texture replay passed.\n";
    std::cout << "Skia raster: all eight drawing operations passed pixel checks.\n";
    std::cout << "Skia error recovery: rejected frame restores canvas state.\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
