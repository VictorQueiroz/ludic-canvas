#include "shaped-run.hpp"
#include "include/core/SkPaint.h"
#include "include/ports/SkTypeface_mac.h"
#import <AppKit/AppKit.h>
#import <CoreText/CoreText.h>
#include <cmath>
#include <type_traits>
#include <utility>

namespace lc {
namespace {
struct Release {
  void operator()(CFTypeRef value) const { CFRelease(value); }
};
template <class T> using Owned = std::unique_ptr<std::remove_pointer_t<T>, Release>;

NSString *string(const std::string &input) {
  auto text = [[NSString alloc] initWithBytes:input.data() length:input.size() encoding:NSUTF8StringEncoding];
  if (!text)
    throw std::runtime_error("Expected UTF-8 text");
  return text;
}

NSFont *face(const TextRequest &request, bool emphasized) {
  CTFontSymbolicTraits traits = emphasized || request.weight >= 0.13 ? kCTFontBoldTrait : 0;
  if (!request.families.empty() && request.families.front().starts_with("italic:"))
    traits |= kCTFontItalicTrait;

  auto styled = [traits](NSFont *font) -> NSFont * {
    if (!traits)
      return font;
    NSFont *copy = (__bridge_transfer NSFont *)CTFontCreateCopyWithSymbolicTraits(
        (__bridge CTFontRef)font, 0, nullptr, traits, traits);
    return copy ?: font;
  };
  NSFont *primary = nil;
  NSMutableArray<NSFontDescriptor *> *fallbacks = [NSMutableArray array];
  for (const auto &family : request.families) {
    auto name = string(family);
    if ([name hasPrefix:@"italic:"])
      name = [name substringFromIndex:7];
    NSFont *font = name.length ? [NSFont fontWithName:name size:request.size] : nil;
    if (!font)
      continue;
    if (!primary)
      primary = styled(font);
    else
      [fallbacks addObject:styled(font).fontDescriptor];
  }
  if (!primary)
    return styled([NSFont systemFontOfSize:request.size weight:std::clamp(request.weight * 2, -1., 1.)]);
  if (!fallbacks.count)
    return primary;
  // Let Core Text resolve whole clusters against the ordered faces before
  // system substitution. Splitting by scalar here would break shaping.
  NSDictionary *attributes = @{(__bridge NSString *)kCTFontCascadeListAttribute : fallbacks};
  Owned<CTFontDescriptorRef> cascade(
      CTFontDescriptorCreateWithAttributes((__bridge CFDictionaryRef)attributes));
  NSFont *font = (__bridge_transfer NSFont *)CTFontCreateCopyWithAttributes(
      (__bridge CTFontRef)primary, request.size, nullptr, cascade.get());
  if (!font)
    throw std::runtime_error("Cannot create font cascade");
  return font;
}

NSAttributedStringKey const emphasisKey = @"LudicEmphasis";
NSAttributedString *attributed(const TextRequest &request) {
  const unichar zero = 0;
  NSString *text = [string(request.text)
      stringByReplacingOccurrencesOfString:[NSString stringWithCharacters:&zero length:1]
                                withString:@"\uFFFD"];
  // Preserve the UTF-16 length of CRLF for selection offsets. CoreText
  // recognizes the pair as a single hard break.
  if (request.upper)
    text = text.uppercaseString;
  NSFont *normal = face(request, false);
  NSFont *bold = nil;
  NSMutableDictionary *attributes = [NSMutableDictionary dictionary];
  if (request.tracking || !request.kerning)
    attributes[NSKernAttributeName] = @(request.tracking * request.size);

  auto result = [[NSMutableAttributedString alloc] init];
  NSArray<NSString *> *parts = request.rich ? [text componentsSeparatedByString:@"**"] : @[ text ];
  bool emphasized = false;
  for (NSString *part in parts) {
    if (emphasized && !bold)
      bold = face(request, true);
    attributes[NSFontAttributeName] = emphasized ? bold : normal;
    attributes[emphasisKey] = @(emphasized);
    [result appendAttributedString:[[NSAttributedString alloc] initWithString:part attributes:attributes]];
    emphasized = !emphasized;
  }
  return result;
}

void appendGlyphs(ShapedRun &out, CTLineRef line, float x, float baseline) {
  const auto runs = CTLineGetGlyphRuns(line);
  for (CFIndex i = 0; i < CFArrayGetCount(runs); ++i) {
    auto run = static_cast<CTRunRef>(CFArrayGetValueAtIndex(runs, i));
    auto count = CTRunGetGlyphCount(run);
    if (!count)
      continue;
    NSDictionary *attributes = (__bridge NSDictionary *)CTRunGetAttributes(run);
    auto font = (__bridge CTFontRef)attributes[NSFontAttributeName];
    if (!font)
      throw std::runtime_error("Missing shaped font");
    auto typeface = SkMakeTypefaceFromCTFont(font);
    if (!typeface)
      throw std::runtime_error("Cannot draw shaped font");
    Glyphs span{
        SkFont(std::move(typeface), CTFontGetSize(font)), [attributes[emphasisKey] boolValue] != NO, {}, {}};
    span.font.setSubpixel(true);
    span.ids.resize(count);
    CTRunGetGlyphs(run, CFRangeMake(0, count), span.ids.data());
    std::vector<CGPoint> positions(count);
    CTRunGetPositions(run, CFRangeMake(0, count), positions.data());
    span.positions.reserve(count);
    for (const auto &point : positions)
      span.positions.push_back(SkPoint::Make(x + point.x, baseline - point.y));
    out.glyphs.push_back(std::move(span));
  }
}
} // namespace

RunPtr shapeText(const TextRequest &request) {
  @autoreleasepool {
    if (!(request.size > 0 && request.size <= 16384) ||
        !(request.lineHeight > 0 && request.lineHeight * request.size <= 1e6) || !(request.width >= 0) ||
        (std::isfinite(request.width) && request.width > 1e6) ||
        !(std::abs(request.tracking * request.size) <= 1e6) || !std::isfinite(request.weight) ||
        request.maxLines > 1000000 || request.text.size() > 1000000 ||
        (request.selection && (request.upper || request.rich)) ||
        (request.align != "left" && request.align != "center" && request.align != "right"))
      throw std::runtime_error("Invalid native text request");
    auto result = std::make_shared<ShapedRun>();
    auto text = attributed(request);
    const auto input = (__bridge CFAttributedStringRef)text;
    Owned<CTTypesetterRef> typesetter(CTTypesetterCreateWithAttributedString(input));
    if (!typesetter)
      throw std::runtime_error("Cannot create text typesetter");

    const CFIndex length = text.length;
    const float height = request.size * request.lineHeight;
    const bool bounded = std::isfinite(request.width);
    CFIndex start = 0;
    for (uint32_t row = 0;; ++row) {
      @autoreleasepool {
        if (row >= 100000)
          throw std::runtime_error("Native text exceeds the line limit");
        const bool last = request.maxLines && row + 1 == request.maxLines;
        CFIndex count = start < length ? CTTypesetterSuggestLineBreak(typesetter.get(), start,
                                                                      bounded ? request.width : 1e15)
                                       : 0;
        if (!count && start < length)
          count = [text.string rangeOfComposedCharacterSequenceAtIndex:start].length;
        const auto end = start + count;
        CFIndex stop = end;
        while (stop > start && [[NSCharacterSet newlineCharacterSet]
                                   characterIsMember:[text.string characterAtIndex:stop - 1]])
          --stop;
        const bool newline = stop < end;
        const bool truncated = last && request.ellipsis && !request.selection && (end < length || newline);
        float x = 0;
        Owned<CTLineRef> line;
        if (truncated) {
          auto tail = [[text attributedSubstringFromRange:NSMakeRange(start, stop - start)] mutableCopy];
          auto token = [[NSAttributedString alloc] initWithString:@"…"
                                                       attributes:[text attributesAtIndex:start
                                                                           effectiveRange:nullptr]];
          [tail appendAttributedString:token];
          Owned<CTLineRef> full(CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)tail));
          Owned<CTLineRef> dots(CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)token));
          if (!bounded)
            line = std::move(full);
          else if (full && dots)
            line.reset(
                CTLineCreateTruncatedLine(full.get(), request.width, kCTLineTruncationEnd, dots.get()));
        } else if (stop > start) {
          line.reset(CTTypesetterCreateLine(typesetter.get(), CFRangeMake(start, stop - start)));
          if (!line)
            throw std::runtime_error("Cannot shape text line");
        }
        if (line) {
          CGFloat ascent = 0, descent = 0;
          const float width = CTLineGetTypographicBounds(line.get(), &ascent, &descent, nullptr);
          result->width = std::max(result->width, width);
          if (bounded && request.align != "left")
            x = (request.width - width) * (request.align == "center" ? 0.5 : 1);
          appendGlyphs(*result, line.get(), x, result->height + (height + ascent - descent) / 2);
        }
        if (request.selection) {
          TextLine metrics{static_cast<uint32_t>(start), result->height, height, {}};
          metrics.positions.reserve(count + 1);
          for (CFIndex index = start; index <= end; ++index) {
            // The offset in the middle of a surrogate pair belongs to its start.
            if (index > start && index < stop &&
                CFStringIsSurrogateLowCharacter([text.string characterAtIndex:index]))
              metrics.positions.push_back(metrics.positions.back());
            else
              metrics.positions.push_back(
                  x + (line ? CTLineGetOffsetForStringIndex(line.get(), std::min(index, stop), nullptr) : 0));
          }
          result->lines.push_back(std::move(metrics));
        }
        result->height += height;
        if (last || (end == length && !newline))
          return result;
        start = end;
      }
    }
  }
}
} // namespace lc
