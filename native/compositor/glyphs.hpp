// Pictures of glyphs, packed into textures.
#pragma once

#include "painter.hpp"

#include <deque>
#include <map>

namespace lc::compositor {
class GlyphAtlas final : public Glyphs {
public:
  explicit GlyphAtlas(const gl::Functions &functions) : gl_(functions) {}
  GlyphAtlas(const GlyphAtlas &) = delete;
  GlyphAtlas &operator=(const GlyphAtlas &) = delete;
  ~GlyphAtlas() override { clear(); }
  void begin() override;
  const Placed *find(const std::shared_ptr<const Font> &font, std::uint16_t glyph, float scale, int quarter,
                     int tone) override;

  static constexpr int side = 1024;
  /** More pages than these last only for one picture. */
  static constexpr std::size_t kept = 4;
  [[nodiscard]] std::size_t pages() const { return pages_.size(); }

private:
  struct Key {
    std::shared_ptr<const Font> font;
    std::uint16_t glyph;
    int quarter, tone;
    float scale;
    auto operator<=>(const Key &) const = default;
  };
  /** Glyphs lie in rows, each as high as its first one. */
  struct Page {
    Image image;
    int x = 0, y = 0, height = 0;
  };
  gl::Functions gl_;
  /** A page keeps its address. */
  std::deque<Page> pages_;
  std::map<Key, Placed> glyphs_;

  void clear();
  Page &room(int width, int height);
};
} // namespace lc::compositor
