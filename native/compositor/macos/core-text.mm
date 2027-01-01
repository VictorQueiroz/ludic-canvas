#include "core-text.hpp"

#include <algorithm>
#include <array>
#include <cmath>

namespace lc::compositor {
namespace {
template <class T> struct Owned {
  T value;
  explicit Owned(T made) : value(made) {}
  Owned(const Owned &) = delete;
  Owned &operator=(const Owned &) = delete;
  ~Owned() {
    if (value != nullptr)
      CFRelease(value);
  }
};

struct Bitmap {
  int width, height;
  std::vector<std::uint8_t> pixels;
};

/** Black on white, or on nothing with the glyph's own colors. */
Bitmap render(CTFontRef font, CGGlyph glyph, int width, int height, CGPoint origin, double scale, bool smooth,
              bool colored) {
  Bitmap result{.width = width, .height = height, .pixels = {}};
  result.pixels.resize(static_cast<std::size_t>(width) * static_cast<std::size_t>(height) * 4, colored ? 0 : 255);
  const Owned space(CGColorSpaceCreateDeviceRGB());
  const auto alpha = static_cast<std::uint32_t>(colored ? kCGImageAlphaPremultipliedLast : kCGImageAlphaNoneSkipLast);
  const Owned context(CGBitmapContextCreate(result.pixels.data(), static_cast<std::size_t>(width),
                                            static_cast<std::size_t>(height), 8, static_cast<std::size_t>(width) * 4,
                                            space.value, alpha | static_cast<std::uint32_t>(kCGBitmapByteOrder32Big)));
  if (context.value == nullptr)
    return {};
  // The painter chooses the part of a pixel, so Core Graphics must not.
  CGContextSetAllowsFontSubpixelQuantization(context.value, false);
  CGContextSetShouldSubpixelQuantizeFonts(context.value, false);
  CGContextSetAllowsFontSubpixelPositioning(context.value, true);
  CGContextSetShouldSubpixelPositionFonts(context.value, true);
  CGContextSetShouldAntialias(context.value, true);
  CGContextSetShouldSmoothFonts(context.value, smooth && !colored);
  CGContextSetGrayFillColor(context.value, 0, 1);
  // Another size of a font could have other outlines.
  CGContextScaleCTM(context.value, scale, scale);
  const CGPoint start = CGPointMake(origin.x / scale, origin.y / scale);
  CTFontDrawGlyphs(font, &glyph, &start, 1, context.value);
  return result;
}

double linear(double value) { return value <= 0.04045 ? value / 12.92 : std::pow((value + 0.055) / 1.055, 2.4); }
double encoded(double value) {
  return value <= 0.0031308 ? value * 12.92 : (1.055 * std::pow(value, 1 / 2.4)) - 0.055;
}

/** Smoothed text is blended by its tone: what coverage gives the color that blending light itself would. */
std::array<std::uint8_t, 256> blending(int tone) {
  std::array<std::uint8_t, 256> table{};
  // Half of the tone, because Core Graphics has widened the outlines already.
  const auto step = static_cast<unsigned>(tone) / 2;
  const double text = ((step << 5) | (step << 2) | (step >> 1)) / 255.0, behind = 1 - text;
  for (std::size_t index = 0; index < table.size(); index++) {
    double coverage = static_cast<double>(index) / 255;
    if (std::abs(text - behind) > 1.0 / 256)
      coverage = (encoded((linear(text) * coverage) + (linear(behind) * (1 - coverage))) - behind) / (text - behind);
    table.at(index) = static_cast<std::uint8_t>(std::lround(std::clamp(coverage, 0.0, 1.0) * 255));
  }
  return table;
}

class CoreTextFont final : public Font {
public:
  CoreTextFont(CTFontRef font, bool smooth)
      : font_(static_cast<CTFontRef>(CFRetain(font))), smooth_(smooth),
        colored_((CTFontGetSymbolicTraits(font) & kCTFontTraitColorGlyphs) != 0) {}
  [[nodiscard]] CTFontRef font() const { return font_.value; }

  [[nodiscard]] GlyphPicture draw(std::uint16_t glyph, float scale, float part, int tone) const override {
    // Core Graphics moves an emoji to a whole pixel, and not always to the nearest one.
    const double shift = colored_ ? std::round(part) : part;
    CGRect box = CGRectZero;
    const CGGlyph id = glyph;
    CTFontGetBoundingRectsForGlyphs(font_.value, kCTFontOrientationHorizontal, &id, &box, 1);
    if (CGRectIsEmpty(box) || !std::isfinite(box.size.width) || !std::isfinite(box.size.height))
      return {};
    // A pixel of room, for outlines that Core Graphics widens.
    const double left = std::floor(box.origin.x * scale) - 1, bottom = std::floor(box.origin.y * scale) - 1;
    const double right = std::ceil((CGRectGetMaxX(box) * scale) + shift) + 1;
    const double top = std::ceil(CGRectGetMaxY(box) * scale) + 1;
    constexpr double largest = 4096;
    if (right - left > largest || top - bottom > largest)
      return {};
    auto drawn = render(font_.value, id, static_cast<int>(right - left), static_cast<int>(top - bottom),
                        CGPointMake(shift - left, -bottom), scale, smooth_, colored_);
    if (!colored_)
      cover(drawn.pixels, tone);
    return {.left = static_cast<int>(left),
            .top = static_cast<int>(-top),
            .width = drawn.width,
            .height = drawn.height,
            .colored = colored_,
            .pixels = std::move(drawn.pixels)};
  }

private:
  Owned<CTFontRef> font_;
  bool smooth_, colored_;

  /** Turns black on white into white with the glyph's coverage. */
  void cover(std::vector<std::uint8_t> &pixels, int tone) const {
    const auto blend = smooth_ ? blending(tone) : std::array<std::uint8_t, 256>{};
    for (std::size_t at = 0; at < pixels.size(); at += 4) {
      const unsigned value = pixels[at + 1];
      // Smoothed coverage has a gamma of two.
      const auto covered = smooth_ ? blend.at(255 - (((value * value) + 128) / 255))
                                   : static_cast<std::uint8_t>(255 - value);
      std::fill_n(pixels.begin() + static_cast<std::ptrdiff_t>(at), 4, covered);
    }
  }
};

/** The person can turn smoothing off, and nothing says so but the result. */
bool smooths() {
  const Owned font(CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, 16, nullptr));
  const UniChar letter = 'S';
  CGGlyph glyph = 0;
  if (font.value == nullptr || !CTFontGetGlyphsForCharacters(font.value, &letter, &glyph, 1))
    return false;
  const auto draw = [&](bool smooth) {
    return render(font.value, glyph, 16, 16, CGPointMake(2, 2), 1, smooth, false).pixels;
  };
  return draw(true) != draw(false);
}
} // namespace

CoreTextFonts::CoreTextFonts() : smooth_(smooths()) {}

std::shared_ptr<const Font> CoreTextFonts::of(CTFontRef font) {
  std::erase_if(fonts_, [](const auto &entry) { return entry.second.expired(); });
  const auto key = CFHash(font);
  const auto [first, last] = fonts_.equal_range(key);
  for (auto entry = first; entry != last; ++entry)
    if (auto known = entry->second.lock();
        known && CFEqual(static_cast<const CoreTextFont &>(*known).font(), font)) // NOLINT(cppcoreguidelines-pro-type-static-cast-downcast)
      return known;
  auto made = std::make_shared<const CoreTextFont>(font, smooth_);
  fonts_.emplace(key, made);
  return made;
}
} // namespace lc::compositor
