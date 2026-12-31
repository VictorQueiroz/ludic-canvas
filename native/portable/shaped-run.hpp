#pragma once
#include "include/core/SkCanvas.h"
#include "include/core/SkFont.h"
#include "text.hpp"

namespace lc {
struct Glyphs {
  SkFont font;
  bool emphasis;
  std::vector<SkGlyphID> ids;
  std::vector<SkPoint> positions;
};

struct ShapedRun final : TextRun {
  std::vector<Glyphs> glyphs;
  void paint(SkCanvas &canvas, const SkPaint &normal, const SkPaint &emphasis,
             uint32_t fragment = 0) const override {
    const auto draw = [&](const Glyphs &span) {
      canvas.drawGlyphs({span.ids.data(), span.ids.size()}, {span.positions.data(), span.positions.size()},
                        SkPoint::Make(0, 0), span.font, span.emphasis ? emphasis : normal);
    };
    if (fragment)
      draw(glyphs.at(fragment - 1));
    else
      std::ranges::for_each(glyphs, draw);
  }
};
} // namespace lc
