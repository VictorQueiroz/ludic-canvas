#include "shaped-run.hpp"
#include "tracking.hpp"
#include "include/core/SkPaint.h"
#include "include/ports/SkTypeface_mac.h"
#import <AppKit/AppKit.h>
#import <CoreFoundation/CFStringTokenizer.h>
#import <CoreText/CoreText.h>
#include <algorithm>
#include <cmath>
#include <map>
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

NSFont *face(const TextFace &request, bool emphasized) {
  CTFontSymbolicTraits traits = emphasized || request.weight >= 0.13 ? kCTFontBoldTrait : 0;
  if (!request.families.empty() && request.families.front().starts_with("italic:"))
    traits |= kCTFontItalicTrait;

  auto styled = [traits](NSFont *font) -> NSFont * {
    if (!traits)
      return font;
    NSFont *copy = (__bridge_transfer NSFont *)CTFontCreateCopyWithSymbolicTraits(
        (__bridge CTFontRef)font, 0, nullptr, traits, traits);
    return copy ? copy : font;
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
NSAttributedStringKey const spanKey = @"LudicSpan";
NSAttributedStringKey const heightKey = @"LudicHeight";
NSAttributedStringKey const leadKey = @"LudicLead";
NSAttributedStringKey const tailKey = @"LudicTail";

bool undrawn(unichar code) {
  return code == '\n' || code == '\r' || code == 0xAD || (code >= 0x200B && code <= 0x200D) ||
         (code >= 0xFE00 && code <= 0xFE0F);
}

// Resolve source offsets before removing markers or expanding capitals. A
// composed character takes the style of its first UTF-16 unit.
NSAttributedString *styledText(const TextRequest &request, NSString *text) {
  uint32_t previous = 0;
  for (const auto &span : request.spans) {
    if (span.start < previous || span.end < span.start || !(span.size > 0 && span.size <= 16384) ||
        !(span.lineHeight >= 0 && span.lineHeight * span.size <= 1e6) ||
        !(std::abs(span.tracking * span.size) <= 1e6) || !std::isfinite(span.weight))
      throw std::runtime_error("Invalid native text span");
    previous = span.end;
  }
  const auto marker = [&](NSUInteger at) {
    return request.rich && at + 1 < text.length && [text characterAtIndex:at] == '*' &&
           [text characterAtIndex:at + 1] == '*';
  };
  // Room goes beside the first and last characters that are drawn, as in the
  // atlas: not beside emphasis markers, line breaks and wrapping controls.
  std::map<NSUInteger, double> leads, tails;
  if (std::ranges::any_of(request.padding, [](const TextPadding &pad) { return pad.room != 0; })) {
    std::vector<NSUInteger> drawn;
    for (NSUInteger at = 0; at < text.length;) {
      if (marker(at)) {
        at += 2;
        continue;
      }
      if (!undrawn([text characterAtIndex:at]))
        drawn.push_back(at);
      at = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:at]);
    }
    auto pads = request.padding;
    std::ranges::stable_sort(pads, {}, &TextPadding::order);
    for (const auto &pad : pads) {
      if (!(pad.room >= 0 && pad.room <= 1e6) || pad.end < pad.start)
        throw std::runtime_error("Invalid native text padding");
      const auto first = std::ranges::lower_bound(drawn, pad.start), end = std::ranges::lower_bound(drawn, pad.end);
      if (first >= end)
        continue;
      // A later span replaces what earlier ones left at the characters it covers.
      for (auto *side : {&leads, &tails})
        side->erase(side->lower_bound(*first), side->upper_bound(*std::prev(end)));
      leads[*first] = pad.room;
      tails[*std::prev(end)] = pad.room;
    }
  }
  const auto edged = [&](NSUInteger at) { return leads.contains(at) || tails.contains(at); };
  const auto room = [](const std::map<NSUInteger, double> &side, NSUInteger at) {
    const auto found = side.find(at);
    return found == side.end() ? 0 : found->second;
  };

  auto result = [[NSMutableAttributedString alloc] init];
  size_t index = 0;
  bool bold = false;
  NSFont *font = nil;
  int current = -2;
  for (NSUInteger start = 0; start < text.length;) {
    if (marker(start)) {
      bold = !bold;
      font = nil;
      start += 2;
      continue;
    }
    while (index < request.spans.size() && request.spans[index].end <= start)
      ++index;
    const int slot = index < request.spans.size() && request.spans[index].start <= start
                         ? static_cast<int>(index) : -1;
    const TextFace &style = slot < 0 ? static_cast<const TextFace &>(request) : request.spans[index];
    if (!font || current != slot) {
      font = face(style, bold);
      current = slot;
    }
    auto end = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:start]);
    // Append a stretch at once, not an attributed string per character.
    if (!edged(start)) {
      const auto limit = index == request.spans.size() ? text.length
                         : slot < 0 ? request.spans[index].start : request.spans[index].end;
      while (end < limit && end < text.length && !marker(end) && !edged(end))
        end = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:end]);
    }
    const double lead = room(leads, start), tail = room(tails, start);
    // Kern participates in the typesetter's width probes. Reserve both
    // edges in the advance, then inset the leading glyph at draw time.
    const double kern = style.tracking * style.size + lead + tail;
    NSMutableDictionary *attrs = [@{NSFontAttributeName : font, emphasisKey : @(bold), spanKey : @(slot),
                                    heightKey : @(style.size * style.lineHeight),
                                    leadKey : @(lead), tailKey : @(tail)} mutableCopy];
    if (kern != 0 || !request.kerning)
      attrs[NSKernAttributeName] = @(kern);
    NSString *part = [text substringWithRange:NSMakeRange(start, end - start)];
    if (request.upper)
      part = part.uppercaseString;
    [result appendAttributedString:[[NSAttributedString alloc] initWithString:part attributes:attrs]];
    start = end;
  }
  return result;
}

NSAttributedString *attributed(const TextRequest &request) {
  const unichar zero = 0;
  NSString *text = [string(request.text)
      stringByReplacingOccurrencesOfString:[NSString stringWithCharacters:&zero length:1]
                                withString:@"\uFFFD"];
  if (!request.spans.empty())
    return styledText(request, text);
  // Preserve the UTF-16 length of CRLF for selection offsets. CoreText
  // recognizes the pair as a single hard break.
  if (request.upper)
    text = text.uppercaseString;
  NSFont *normal = face(request, false);
  NSFont *bold = nil;
  NSMutableDictionary *attributes = [NSMutableDictionary dictionary];
  // Core Text's tracking attribute supersedes its kern attribute. Keep pair
  // adjustments in shaping and apply spacing to the resulting clusters.
  if (!request.kerning)
    attributes[NSKernAttributeName] = @0.0;
  if (request.tracking != 0)
    attributes[NSLigatureAttributeName] = @0;

  auto result = [[NSMutableAttributedString alloc] init];
  bool emphasized = false;
  // Match delimiters literally, even before a combining mark. Otherwise
  // NSString can treat the mark as part of the second asterisk.
  for (NSUInteger start = 0; start < text.length;) {
    const auto delimiter = request.rich ? [text rangeOfString:@"**"
                                                      options:NSLiteralSearch
                                                        range:NSMakeRange(start, text.length - start)]
                                        : NSMakeRange(NSNotFound, 0);
    const auto end = delimiter.location == NSNotFound ? text.length : delimiter.location;
    NSString *part = [text substringWithRange:NSMakeRange(start, end - start)];
    if (emphasized && !bold)
      bold = face(request, true);
    attributes[NSFontAttributeName] = emphasized ? bold : normal;
    attributes[emphasisKey] = @(emphasized);
    [result appendAttributedString:[[NSAttributedString alloc] initWithString:part attributes:attributes]];
    start = end + delimiter.length;
    emphasized = !emphasized;
  }
  return result;
}

// Map UTF-16 indices to grapheme clusters once for all line-break probes.
std::vector<size_t> clusterMap(NSString *text) {
  std::vector<size_t> result(text.length + 1);
  size_t cluster = 0;
  for (NSUInteger i = 0; i < text.length;) {
    const auto end = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:i]);
    std::fill_n(result.begin() + static_cast<std::ptrdiff_t>(i), end - i, cluster);
    if (![[NSCharacterSet newlineCharacterSet] characterIsMember:[text characterAtIndex:i]])
      ++cluster;
    i = end;
  }
  result.back() = cluster;
  return result;
}

// A truncation token is shaped from its own string, not the original
// paragraph. Its indices are local even when it follows a surrogate pair.
NSAttributedStringKey const tokenKey = @"LudicTruncationToken";
std::pair<size_t, size_t> clusterSpan(CTRunRef run, const std::vector<size_t> &clusters) {
  if (clusters.empty())
    return {};
  auto *attributes = (__bridge NSDictionary *)CTRunGetAttributes(run);
  if (attributes[tokenKey])
    return {0, 1};
  const auto range = CTRunGetStringRange(run);
  return {clusters.at(range.location), clusters.at(range.location + range.length)};
}

// Use the platform line-break iterator rather than assuming ASCII spaces
// or treating every grapheme as a legal wrap. Indices are paragraph-local.
std::vector<size_t> breakOffsets(NSString *text, const std::vector<size_t> &clusters, CFIndex start,
                                 CFIndex length) {
  Owned<CFStringTokenizerRef> tokenizer(CFStringTokenizerCreate(nullptr, (__bridge CFStringRef)text,
                                                                CFRangeMake(start, length),
                                                                kCFStringTokenizerUnitLineBreak, nullptr));
  if (!tokenizer)
    throw std::runtime_error("Cannot index text breaks");
  std::vector<size_t> offsets;
  while (CFStringTokenizerAdvanceToNextToken(tokenizer.get()) != kCFStringTokenizerTokenNone) {
    const auto range = CFStringTokenizerGetCurrentTokenRange(tokenizer.get());
    const auto end = range.location + range.length;
    if (end > start && end <= start + length)
      offsets.push_back(clusters.at(end) - clusters.at(start));
  }
  offsets.push_back(clusters.at(start + length) - clusters.at(start));
  return offsets;
}

// Aggregate logical advances, not visual positions: RTL runs can arrive
// in reverse order and fallback faces can split a single grapheme.
std::vector<double> clusterAdvances(CTLineRef line, const std::vector<size_t> &clusters, CFIndex start,
                                    CFIndex end) {
  const auto origin = clusters.at(start);
  std::vector<double> widths(clusters.at(end) - origin);
  const auto *const runs = CTLineGetGlyphRuns(line);
  for (CFIndex i = 0; i < CFArrayGetCount(runs); ++i) {
    const auto *run = static_cast<CTRunRef>(CFArrayGetValueAtIndex(runs, i));
    const auto count = CTRunGetGlyphCount(run);
    if (!count)
      continue;
    std::vector<CFIndex> indices(count);
    std::vector<CGSize> advances(count);
    CTRunGetStringIndices(run, CFRangeMake(0, count), indices.data());
    CTRunGetAdvances(run, CFRangeMake(0, count), advances.data());
    for (CFIndex j = 0; j < count; ++j) {
      if (indices[j] < start || indices[j] >= end)
        continue;
      const auto slot = clusters.at(indices[j]) - origin;
      if (slot < widths.size())
        widths[slot] += advances[j].width;
    }
  }
  return widths;
}

using Measure = std::pair<double, size_t>;
Measure measureLine(CTLineRef line, const std::vector<size_t> &clusters) {
  if (!line)
    return {};
  size_t count = 0;
  const auto *const runs = CTLineGetGlyphRuns(line);
  for (CFIndex i = 0; i < CFArrayGetCount(runs); ++i) {
    const auto *run = static_cast<CTRunRef>(CFArrayGetValueAtIndex(runs, i));
    const auto [first, last] = clusterSpan(run, clusters);
    count += last - first;
  }
  return {CTLineGetTypographicBounds(line, nullptr, nullptr, nullptr), count};
}

void appendGlyphs(ShapedRun &out, CTLineRef line, float x, float baseline,
                  const std::vector<size_t> &clusters, double spacing, ClusterOrder &order, uint32_t row) {
  const auto *const runs = CTLineGetGlyphRuns(line);
  for (CFIndex i = 0; i < CFArrayGetCount(runs); ++i) {
    const auto *run = static_cast<CTRunRef>(CFArrayGetValueAtIndex(runs, i));
    auto count = CTRunGetGlyphCount(run);
    auto *attributes = (__bridge NSDictionary *)CTRunGetAttributes(run);
    const bool marker = spacing != 0 && attributes[tokenKey];
    if (spacing != 0 && !marker) {
      const auto range = CTRunGetStringRange(run);
      order.visit(clusters, range.location, range.length, CTRunGetStatus(run) & kCTRunStatusRightToLeft);
    }
    if (!count)
      continue;
    const auto *font = (__bridge CTFontRef)attributes[NSFontAttributeName];
    if (!font)
      throw std::runtime_error("Missing shaped font");
    auto typeface = SkMakeTypefaceFromCTFont(font);
    if (!typeface)
      throw std::runtime_error("Cannot draw shaped font");
    Glyphs span{
        SkFont(std::move(typeface), static_cast<SkScalar>(CTFontGetSize(font))), [attributes[emphasisKey] boolValue] != NO, {}, {}};
    span.font.setSubpixel(true);
    span.ids.resize(count);
    CTRunGetGlyphs(run, CFRangeMake(0, count), span.ids.data());
    std::vector<CGPoint> positions(count);
    CTRunGetPositions(run, CFRangeMake(0, count), positions.data());
    const double lead = [attributes[leadKey] doubleValue];
    if (attributes[spanKey]) {
      CGFloat ascent = 0, descent = 0;
      const auto advance = CTRunGetTypographicBounds(run, CFRangeMake(0, count), &ascent, &descent, nullptr);
      const auto left = x + positions.front().x;
      out.fragments.push_back({[attributes[spanKey] intValue], row, left, left + advance, baseline,
                               CTFontGetSize(font), -ascent, descent, lead, [attributes[tailKey] doubleValue]});
    }
    span.positions.reserve(count);
    const auto tokenOffset = marker ? order.marker() : 0;
    std::vector<CFIndex> indices;
    if (spacing != 0 && !marker) {
      indices.resize(count);
      CTRunGetStringIndices(run, CFRangeMake(0, count), indices.data());
    }
    for (CFIndex j = 0; j < count; ++j) {
      const auto visual = indices.empty() ? tokenOffset : order.offset(clusters.at(indices[j]));
      span.positions.push_back(
          SkPoint::Make(static_cast<float>(x + positions[j].x + lead + spacing * static_cast<double>(visual)),
                        static_cast<float>(baseline - positions[j].y)));
    }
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
    const auto *const input = (__bridge CFAttributedStringRef)text;
    Owned<CTTypesetterRef> typesetter(CTTypesetterCreateWithAttributedString(input));
    if (!typesetter)
      throw std::runtime_error("Cannot create text typesetter");

    const auto length = static_cast<CFIndex>(text.length);
    const auto baseHeight = static_cast<float>(request.size * request.lineHeight);
    const bool styled = !request.spans.empty();
    const bool bounded = std::isfinite(request.width);
    const auto spacing = styled ? 0 : request.tracking * request.size;
    const auto clusters = spacing != 0 || (styled && request.selection) ? clusterMap(text.string) : std::vector<size_t>{};
    TrackingIndex index;
    CFIndex start = 0;
    for (uint32_t row = 0;; ++row) {
      @autoreleasepool {
        if (row >= 100000)
          throw std::runtime_error("Native text exceeds the line limit");
        const bool last = request.maxLines && row + 1 == request.maxLines;
        const auto suggest = [&](double width) {
          return start < length ? CTTypesetterSuggestLineBreak(typesetter.get(), start, width) : 0;
        };
        const auto gap = bounded ? spacing : 0;
        const auto remaining = gap < 0 ? clusters.back() - clusters.at(start) : size_t(length - start);
        const auto fit = [&](double width) -> size_t {
          const auto origin = clusters.at(start);
          if (!index.contains(origin)) {
            const auto n = suggest(1e15);
            if (!n)
              return 0;
            Owned<CTLineRef> paragraph(CTTypesetterCreateLine(typesetter.get(), CFRangeMake(start, n)));
            if (!paragraph)
              throw std::runtime_error("Cannot measure tracked paragraph");
            index.reset(origin, clusterAdvances(paragraph.get(), clusters, start, start + n), gap,
                        breakOffsets(text.string, clusters, start, n));
          }
          return index.fit(origin, width);
        };
        const auto countAt = [&](double width) {
          return clusters.at(start + suggest(width)) - clusters.at(start);
        };
        const auto limit = gap < 0 && index.contains(clusters.at(start))
                               ? fit(request.width)
                               : trackingLimit(request.width, gap, remaining, countAt);
        const auto budget = trackingBudget(
            request.width, gap, limit,
            [&](double width) {
              const auto n = suggest(width);
              if (!n)
                return Measure{};
              Owned<CTLineRef> probe(CTTypesetterCreateLine(typesetter.get(), CFRangeMake(start, n)));
              if (!probe)
                throw std::runtime_error("Cannot measure text line");
              return Measure{CTLineGetTypographicBounds(probe.get(), nullptr, nullptr, nullptr),
                             clusters.at(start + n) - clusters.at(start)};
            },
            [&] { return fit(request.width); });
        CFIndex count = suggest(bounded ? budget : 1e15);
        if (!count && start < length)
          count = static_cast<CFIndex>([text.string rangeOfComposedCharacterSequenceAtIndex:start].length);
        const auto end = start + count;
        CFIndex stop = end;
        while (stop > start && [[NSCharacterSet newlineCharacterSet]
                                   characterIsMember:[text.string characterAtIndex:stop - 1]])
          --stop;
        const bool newline = stop < end;
        const bool truncated = last && request.ellipsis && !request.selection && (end < length || newline);
        Owned<CTLineRef> line;
        std::vector<size_t> tailClusters;
        if (truncated) {
          NSMutableAttributedString *tail =
              [[text attributedSubstringFromRange:NSMakeRange(start, stop - start)] mutableCopy];
          NSMutableDictionary *attrs = [[text attributesAtIndex:start effectiveRange:nullptr] mutableCopy];
          if (styled) {
            attrs[leadKey] = @0;
            attrs[tailKey] = @0;
            [attrs removeObjectForKey:NSKernAttributeName];
          }
          attrs[tokenKey] = @1;
          auto token = [[NSAttributedString alloc] initWithString:@"…" attributes:attrs];
          [tail appendAttributedString:token];
          if (spacing != 0)
            tailClusters = clusterMap(tail.string);
          Owned<CTLineRef> full(CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)tail));
          Owned<CTLineRef> dots(CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)token));
          if (!bounded)
            line = std::move(full);
          else if (full && dots &&
                   CTLineGetTypographicBounds(dots.get(), nullptr, nullptr, nullptr) + spacing <= request.width) {
            auto truncate = [&](double width) {
              return Owned<CTLineRef>(
                  CTLineCreateTruncatedLine(full.get(), width, kCTLineTruncationEnd, dots.get()));
            };
            const auto available = trackingBudget(
                request.width, spacing, tail.length,
                [&](double width) { return measureLine(truncate(width).get(), tailClusters); },
                [&] {
                  const auto marker =
                      CTLineGetTypographicBounds(dots.get(), nullptr, nullptr, nullptr) + spacing;
                  // Only the copied prefix can precede the marker. A later
                  // shrinking suffix of the paragraph is not a candidate.
                  TrackingIndex tailIndex;
                  tailIndex.reset(0, clusterAdvances(full.get(), tailClusters, 0,
                                                      static_cast<CFIndex>(tail.length) - 1), spacing);
                  return 1 + tailIndex.fit(0, request.width - marker);
                });
            line = truncate(available);
          }
        }
        // A missing or oversized marker must not erase a fitting prefix.
        // Only a line from the copied tail uses substring-relative indices.
        const bool fromTail = line != nullptr;
        if (!line && stop > start) {
          line.reset(CTTypesetterCreateLine(typesetter.get(), CFRangeMake(start, stop - start)));
          if (!line)
            throw std::runtime_error("Cannot shape text line");
          if (truncated && bounded) {
            const auto advance = CTLineGetTypographicBounds(line.get(), nullptr, nullptr, nullptr);
            const auto n = spacing != 0 ? clusters.at(stop) - clusters.at(start) : 0;
            if (advance + static_cast<double>(n) * spacing > request.width)
              line.reset();
          }
        }
        CGFloat ascent = 0, descent = 0;
        const auto &map = fromTail ? tailClusters : clusters;
        float height = baseHeight;
        if (styled && line) {
          const auto *const runs = CTLineGetGlyphRuns(line.get());
          for (CFIndex i = 0; i < CFArrayGetCount(runs); ++i) {
            const auto *run = static_cast<CTRunRef>(CFArrayGetValueAtIndex(runs, i));
            auto *attrs = (__bridge NSDictionary *)CTRunGetAttributes(run);
            height = std::max(height, [attrs[heightKey] floatValue]);
          }
        }
        float width = 0;
        if (line) {
          // For a contiguous line the source range is authoritative, even
          // when two font runs share a cluster or emit an extra glyph.
          const auto count = spacing == 0 ? 0 : fromTail ? measureLine(line.get(), map).second
                                                     : clusters.at(stop) - clusters.at(start);
          width = static_cast<float>(CTLineGetTypographicBounds(line.get(), &ascent, &descent, nullptr) +
                                     spacing * static_cast<double>(count));
          result->width = std::max(result->width, width);
        }
        // Carets keep the aligned origin even on rows without any glyphs.
        float x = 0;
        if (bounded && request.align != "left")
          x = static_cast<float>((request.width - width) * (request.align == "center" ? 0.5 : 1));
        ClusterOrder order(spacing != 0 ? map.at(fromTail ? 0 : start) : 0);
        if (line)
          appendGlyphs(*result, line.get(), x,
                       static_cast<float>(result->height + (height + ascent - descent) / 2), map, spacing, order, row);
        if (request.selection) {
          TextLine metrics{static_cast<uint32_t>(start), result->height, height, {}};
          metrics.positions.reserve(count + 1);
          for (CFIndex index = start; index <= end; ++index) {
            // A surrogate pair has one caret. With tracking, the whole
            // composed character shares its leading insertion position.
            if (index > start && index < stop &&
                ((!clusters.empty() && clusters[index] == clusters[index - 1]) ||
                 CFStringIsSurrogateLowCharacter([text.string characterAtIndex:index]))) {
              metrics.positions.push_back(metrics.positions.back());
              continue;
            }
            const auto at = std::min(index, stop);
            CGFloat secondary = 0;
            const auto primary = line ? CTLineGetOffsetForStringIndex(line.get(), at, &secondary) : 0;
            const auto slot = spacing != 0 && line ? order.caret(clusters.at(at), primary, secondary) : 0;
            metrics.positions.push_back(static_cast<float>(x + primary + spacing * static_cast<double>(slot)));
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
