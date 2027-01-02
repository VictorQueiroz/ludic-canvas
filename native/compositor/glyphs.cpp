#include "glyphs.hpp"

#include <algorithm>

namespace lc::compositor {
namespace {
// The painter never uses this unit, so it need not know what is bound here.
constexpr unsigned ownUnit = gl::texture0 + 5;
} // namespace

void GlyphAtlas::clear() {
  glyphs_.clear();
  for (const auto &page : pages_)
    gl_.DeleteTextures(1, &page.image->name);
  pages_.clear();
}

void GlyphAtlas::begin() {
  // Nothing tells when a run's last picture has gone. What is still shown is drawn again.
  if (pages_.size() > kept)
    clear();
}

GlyphAtlas::Page &GlyphAtlas::room(int width, int height) {
  if (!pages_.empty()) {
    auto &page = pages_.back();
    if (page.x + width > side) {
      page.y += page.height;
      page.x = page.height = 0;
    }
    if (page.y + height <= side)
      return page;
  }
  unsigned name = 0;
  gl_.GenTextures(1, &name);
  gl_.ActiveTexture(ownUnit);
  gl_.BindTexture(gl::texture2d, name);
  // A filtered edge reads the gap beside a glyph, which has to be clear.
  const std::vector<std::uint8_t> clear(std::size_t{side} * side * 4);
  gl_.TexImage2D(gl::texture2d, 0, static_cast<int>(gl::rgba), side, side, 0, gl::rgba, gl::unsignedByte, clear.data());
  for (const auto &[parameter, value] : {std::pair{gl::minFilter, gl::linear},
                                         {gl::magFilter, gl::linear},
                                         {gl::wrapS, gl::clampToEdge},
                                         {gl::wrapT, gl::clampToEdge}})
    gl_.TexParameteri(gl::texture2d, parameter, value);
  return pages_.emplace_back(
      Page{.image = std::make_shared<const Texture>(Texture{.name = name, .width = side, .height = side})});
}

const Placed *GlyphAtlas::find(const std::shared_ptr<const Font> &font, std::uint16_t glyph, float scale,
                               int quarter, int tone) {
  const auto [entry, added] = glyphs_.try_emplace(Key{.font = font, .glyph = glyph, .quarter = quarter, .tone = tone, .scale = scale});
  auto &placed = entry->second;
  if (added) {
    const auto picture = font->draw(glyph, scale, static_cast<float>(quarter) / 4, tone);
    const auto bytes = static_cast<std::size_t>(std::max(picture.width, 0)) *
                       static_cast<std::size_t>(std::max(picture.height, 0)) * 4;
    if (bytes != 0 && picture.pixels.size() == bytes && picture.width < side && picture.height < side) {
      auto &page = room(picture.width + 1, picture.height + 1);
      gl_.ActiveTexture(ownUnit);
      gl_.BindTexture(gl::texture2d, page.image->name);
      gl_.TexSubImage2D(gl::texture2d, 0, page.x, page.y, picture.width, picture.height, gl::rgba, gl::unsignedByte,
                        picture.pixels.data());
      const auto at = [](int pixel) { return static_cast<float>(pixel) / side; };
      placed = {.page = &page.image,
                .uv = {.left = at(page.x),
                       .top = at(page.y),
                       .right = at(page.x + picture.width),
                       .bottom = at(page.y + picture.height)},
                .box = {.left = static_cast<float>(picture.left),
                        .top = static_cast<float>(picture.top),
                        .right = static_cast<float>(picture.left + picture.width),
                        .bottom = static_cast<float>(picture.top + picture.height)},
                .colored = picture.colored};
      page.x += picture.width + 1;
      page.height = std::max(page.height, picture.height + 1);
    }
  }
  return placed.page == nullptr ? nullptr : &placed;
}
} // namespace lc::compositor
