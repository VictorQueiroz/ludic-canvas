// Pictures of glyphs from Core Text.
#pragma once

#include "../run.hpp"

#import <CoreText/CoreText.h>

#include <unordered_map>

namespace lc::compositor {
/** One application's fonts. It belongs to the thread that shapes its text, and what it returns to any. */
class CoreTextFonts {
public:
  CoreTextFonts();
  /** The same object for equal fonts, as long as something uses it. */
  std::shared_ptr<const Font> of(CTFontRef font);

private:
  /** Whether this Mac draws smoothed text with wider outlines. */
  bool smooth_ = false;
  std::unordered_multimap<CFHashCode, std::weak_ptr<const Font>> fonts_;
};
} // namespace lc::compositor
