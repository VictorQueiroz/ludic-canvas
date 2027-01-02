// Text that the platform has shaped. This compositor places its glyphs and asks the platform for their pictures.
#pragma once

#include "geometry.hpp"

#include <cstdint>
#include <memory>
#include <vector>

namespace lc::compositor {
/** What a glyph looks like at one size. */
struct GlyphPicture {
  /** From the glyph's origin, in whole pixels, with y down. */
  int left = 0, top = 0;
  int width = 0, height = 0;
  /** It has colors of its own, as an emoji does. Any other picture is white, and takes the text's color. */
  bool colored = false;
  /** Premultiplied RGBA from the top left. */
  std::vector<std::uint8_t> pixels;
};

/** A face at a size. Any thread may use it, and several at once. */
class Font {
public:
  Font() = default;
  Font(const Font &) = delete;
  Font &operator=(const Font &) = delete;
  virtual ~Font() = default;
  /** With `scale` pixels for each unit, and its origin `shift` pixels into the first one. Platforms draw dark
   * text stronger than light text: `tone` is the text's luminance, from 0 for black to 7 for white. */
  [[nodiscard]] virtual GlyphPicture draw(std::uint16_t glyph, float scale, float shift, int tone) const = 0;
};

struct Glyph {
  std::uint16_t id = 0;
  /** The origin, in units from the top left of the run. */
  float x = 0, y = 0;
};

/** A paragraph that is shaped and broken into lines. It never changes, so threads can share it. */
struct Run {
  struct Fragment {
    /** The same object for the same face and size, or each run brings its own pictures. */
    std::shared_ptr<const Font> font;
    float size = 0;
    bool emphasis = false;
    std::vector<Glyph> glyphs;
  };
  std::vector<Fragment> fragments;
};
} // namespace lc::compositor
