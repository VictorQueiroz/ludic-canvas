// Runs that the compositor draws.
#pragma once
#include "compositor/macos/core-text.hpp"
#include "text.hpp"

namespace lc {
struct GlyphRun final : TextRun {
  std::shared_ptr<const compositor::Run> glyphs;
};

/** On the thread that owns `fonts`. */
inline std::shared_ptr<const GlyphRun> shapeGlyphs(compositor::CoreTextFonts &fonts, const TextRequest &request) {
  auto run = std::make_shared<GlyphRun>();
  auto glyphs = std::make_shared<compositor::Run>();
  shape(request, *run, [&](const GlyphSpan &span) {
    auto &fragment = glyphs->fragments.emplace_back();
    fragment.font = fonts.of(static_cast<CTFontRef>(span.font.get()));
    fragment.size = span.size;
    fragment.emphasis = span.emphasis;
    fragment.glyphs.reserve(span.ids.size());
    for (size_t i = 0; i < span.ids.size(); ++i)
      fragment.glyphs.push_back({.id = span.ids[i], .x = span.positions[i][0], .y = span.positions[i][1]});
  });
  run->glyphs = std::move(glyphs);
  return run;
}
} // namespace lc
