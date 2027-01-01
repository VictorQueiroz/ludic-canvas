// Runs that Skia draws.
#include "shaped-run.hpp"
#include "include/core/SkPaint.h"
#include "include/ports/SkTypeface_mac.h"

namespace lc {
RunPtr shapeText(const TextRequest &request) {
  auto run = std::make_shared<ShapedRun>();
  shape(request, *run, [&](GlyphSpan &&span) {
    auto typeface = SkMakeTypefaceFromCTFont(static_cast<CTFontRef>(span.font.get()));
    if (!typeface)
      throw std::runtime_error("Cannot draw shaped font");
    Glyphs glyphs{SkFont(std::move(typeface), span.size), span.emphasis, std::move(span.ids), {}};
    glyphs.font.setSubpixel(true);
    glyphs.positions.reserve(span.positions.size());
    for (const auto &[x, y] : span.positions)
      glyphs.positions.push_back(SkPoint::Make(x, y));
    run->glyphs.push_back(std::move(glyphs));
  });
  return run;
}
} // namespace lc
