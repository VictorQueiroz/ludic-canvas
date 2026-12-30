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
  void paint(SkCanvas &canvas, const SkPaint &normal, const SkPaint &emphasis) const override {
    for (const auto &span : glyphs)
      canvas.drawGlyphs({span.ids.data(), span.ids.size()}, {span.positions.data(), span.positions.size()},
                        SkPoint::Make(0, 0), span.font, span.emphasis ? emphasis : normal);
  }
};
} // namespace lc
