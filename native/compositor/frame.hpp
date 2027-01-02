// The one C++ reader of retained layer frames, for every native renderer: docs/PORTABILITY.md,
// "Retained layer protocol". It builds without exceptions, so it also runs as WebAssembly.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <span>
#include <unordered_map>
#include <utility>
#include <vector>

namespace lc {
/** Floats in one drawing command. */
inline constexpr std::size_t commandStride = 24;

// src/platform/draw-ops.ts
enum class DrawOp : std::uint8_t {
  rect,
  ring,
  gradient,
  image,
  glyph,
  glow,
  line,
  clip,
  textRun,
  layerOpen,
  layerReuse,
  layerClose,
  innerGlow,
  backdrop
};

/** Why a frame cannot replace the one before it. */
enum class Refusal : std::uint8_t {
  none,
  protocol,
  tooLong,
  notFinite,
  operation,
  surfaceHeader,
  surfaceRadius,
  surfaceJoin,
  surfaceEffect,
  layerHeader,
  duplicateLayer,
  unmatchedClose,
  unclosedLayer,
  unknownLayer,
  textCommand,
  textFragment,
  unknownText,
  conflictingText,
  imageSlot,
  unknownImage,
  // Found by the compositor, not by the frame reader.
  base,
  motion,
  scroll,
  failed
};

constexpr const char *describe(Refusal refusal) {
  switch (refusal) {
  case Refusal::none:
    return "Accepted";
  case Refusal::protocol:
    return "Invalid drawing protocol or command length";
  case Refusal::tooLong:
    return "Expanded draw buffer exceeds limit";
  case Refusal::notFinite:
    return "Non-finite drawing command";
  case Refusal::operation:
    return "Unsupported drawing command";
  case Refusal::surfaceHeader:
    return "Invalid surface header";
  case Refusal::surfaceRadius:
    return "Invalid surface radius";
  case Refusal::surfaceJoin:
    return "Invalid surface join padding";
  case Refusal::surfaceEffect:
    return "Invalid inner glow or backdrop";
  case Refusal::layerHeader:
    return "Invalid layer header";
  case Refusal::duplicateLayer:
    return "Duplicate layer id";
  case Refusal::unmatchedClose:
    return "No matching layer open";
  case Refusal::unclosedLayer:
    return "Unclosed layer";
  case Refusal::unknownLayer:
    return "Unknown retained layer";
  case Refusal::textCommand:
    return "Invalid native text command";
  case Refusal::textFragment:
    return "Invalid native text fragment or version";
  case Refusal::unknownText:
    return "Unknown native text run in frame";
  case Refusal::conflictingText:
    return "Conflicting native text handles";
  case Refusal::imageSlot:
    return "Invalid image slot";
  case Refusal::unknownImage:
    return "Unknown renderer resource";
  case Refusal::base:
    return "Built on a commit that is not shown";
  case Refusal::motion:
    return "Invalid layer animation";
  case Refusal::scroll:
    return "Invalid scroll region";
  case Refusal::failed:
    return "The graphics context failed";
  }
  return "Unknown refusal";
}

/** One complete picture. It owns everything it draws, so a released image or text run stays alive
 * until the last frame that shows it is gone. Image and Text are owning handles, and a text run has a
 * list of `fragments`. */
template <class Image, class Text> struct Frame {
  /** The records between a layer's header and its closing record, which is the last one included. */
  struct Range {
    std::size_t start, end;
  };
  int version = 1;
  std::vector<float> commands;
  /** In the order the commands' image slots name them. */
  std::vector<Image> images;
  std::unordered_map<std::uint32_t, Text> text;
  std::unordered_map<std::uint32_t, Range> layers;
};

/** Expands one submission into a complete frame. `previous` is the frame its layer references mean. */
template <class Image, class Text> class FrameReader {
public:
  using Picture = Frame<Image, Text>;
  using Images = std::unordered_map<std::uint32_t, Image>;
  using Texts = std::unordered_map<std::uint32_t, Text>;
  static constexpr std::size_t maximumFloats = std::size_t{64} * 1024 * 1024 / sizeof(float);

  /** `next` is meaningful only if the result is `Refusal::none`. `resources` maps the submission's image
   * slots to ids in `images`. */
  static Refusal read(const Picture &previous, int version, std::span<const float> data,
                      std::span<const std::uint32_t> resources, const Images &images, const Texts &texts,
                      Picture &next) {
    if ((version != 1 && version != 2) || data.size() % commandStride != 0 || data.size() > maximumFloats)
      return Refusal::protocol;
    next = Picture{};
    next.version = version;
    next.commands.reserve(std::max(data.size(), previous.commands.size()));
    FrameReader reader{previous, resources, images, texts, next};
    for (std::size_t at = 0; at < data.size(); at += commandStride) {
      if (const auto refusal = reader.append(data.subspan(at).template first<commandStride>(), false);
          refusal != Refusal::none)
        return refusal;
      if (data[at] != static_cast<float>(DrawOp::layerReuse))
        continue;
      const auto found = previous.layers.find(reader.stack_.back());
      if (found == previous.layers.end())
        return Refusal::unknownLayer;
      // The old list contains only complete pairs. Copying its body through the closing record also
      // indexes every descendant for the next frame.
      const std::span<const float> body = previous.commands;
      for (auto i = found->second.start; i < found->second.end; i += commandStride)
        if (const auto refusal = reader.append(body.subspan(i).template first<commandStride>(), true);
            refusal != Refusal::none)
          return refusal;
    }
    return reader.stack_.empty() ? Refusal::none : Refusal::unclosedLayer;
  }

private:
  using Record = std::span<const float, commandStride>;
  const Picture &previous_;
  std::span<const std::uint32_t> resources_;
  const Images &images_;
  const Texts &texts_;
  Picture &next_;
  std::unordered_map<const void *, std::size_t> slots_;
  std::vector<std::uint32_t> stack_;

  FrameReader(const Picture &previous, std::span<const std::uint32_t> resources, const Images &images,
              const Texts &texts, Picture &next)
      : previous_(previous), resources_(resources), images_(images), texts_(texts), next_(next) {}

  // Ids are positive 24-bit integers: the range a float holds exactly.
  static bool identifier(float value) {
    return value >= 1 && value <= 0xffffff && std::floor(value) == value;
  }

  static bool effect(Record record) { return record[0] > static_cast<float>(DrawOp::layerClose); }

  /** An inner glow has its center, sigma, floor and edge fade before its shape, and a backdrop its sigma. */
  static Refusal light(Record record) {
    const bool glow = record[0] == static_cast<float>(DrawOp::innerGlow);
    const bool valid = glow ? record[11] > 0 && record[12] >= 0 && record[12] <= 1 && record[13] >= 0 : record[9] > 0;
    return valid ? surface(record) : Refusal::surfaceEffect;
  }

  // Version 2 may carry surface version 1 in the reserved shape tail. Check the float header before
  // converting it.
  static Refusal surface(Record record) {
    const bool tail = record[0] == static_cast<float>(DrawOp::gradient) || effect(record);
    const bool ring = record[0] == static_cast<float>(DrawOp::ring);
    const auto shape = record.subspan(tail ? 14 : 11);
    if (shape[0] == 0)
      return effect(record) ? Refusal::surfaceHeader : Refusal::none;
    const float w = record[3], h = record[4];
    if (shape[0] < 4096 || shape[0] >= 8192 || std::floor(shape[0]) != shape[0] || w <= 0 || h <= 0 ||
        shape[5] < 0 || shape[6] < 0 || (ring && record[10] <= 0))
      return Refusal::surfaceHeader;
    const auto flags = static_cast<std::uint32_t>(shape[0]);
    for (std::uint32_t i = 0; i < 4; i++) {
      const std::uint32_t kind = (flags >> (2 * i)) & 3;
      const float limit = kind == 2 ? h : kind == 3 ? w : std::fmin(w, h);
      const float r = shape[i + 1];
      if (r < 0 || r > limit / 2 || (kind == 2 && r > shape[5]) || (kind == 3 && r > shape[6]))
        return Refusal::surfaceRadius;
      // An open join extends the stroke perpendicular to the flare.
      if (ring && r > 0 && kind >= 2) {
        const bool horizontal = kind == 2;
        const std::uint32_t edge = horizontal ? ((i & 2U) != 0 ? 10U : 8U) : ((i & 1U) != 0 ? 9U : 11U);
        if ((flags & (1U << edge)) != 0 && shape[horizontal ? 6 : 5] < record[10])
          return Refusal::surfaceJoin;
      }
    }
    return Refusal::none;
  }

  Refusal open(Record record, std::size_t at) {
    if (!identifier(record[1]) || (record[15] != 0 && record[15] != 1))
      return Refusal::layerHeader;
    const auto key = static_cast<std::uint32_t>(record[1]);
    if (!next_.layers.emplace(key, typename Picture::Range{at + commandStride, 0}).second)
      return Refusal::duplicateLayer;
    next_.commands[at] = static_cast<float>(DrawOp::layerOpen);
    stack_.push_back(key);
    return Refusal::none;
  }

  Refusal close(std::size_t at) {
    if (stack_.empty())
      return Refusal::unmatchedClose;
    next_.layers.at(stack_.back()).end = at + commandStride;
    stack_.pop_back();
    return Refusal::none;
  }

  Refusal text(Record record, bool retained) {
    if (!identifier(record[1]) || record[4] <= 0)
      return Refusal::textCommand;
    const auto &table = retained ? previous_.text : texts_;
    const auto entry = table.find(static_cast<std::uint32_t>(record[1]));
    if (entry == table.end() || !entry->second)
      return Refusal::unknownText;
    // Text version 2 draws one fragment of the run, counted from 1.
    const float format = record[13], fragment = record[14];
    if ((format != 0 || fragment != 0) &&
        (next_.version != 2 || format != 2 || !identifier(fragment) ||
         static_cast<std::size_t>(fragment) > entry->second->fragments.size()))
      return Refusal::textFragment;
    const auto [slot, inserted] = next_.text.emplace(entry->first, entry->second);
    return inserted || slot->second == entry->second ? Refusal::none : Refusal::conflictingText;
  }

  Refusal image(Record record, std::size_t at, bool retained) {
    const float slot = record[13];
    if (slot < 0 || std::floor(slot) != slot ||
        slot >= static_cast<float>(retained ? previous_.images.size() : resources_.size()))
      return Refusal::imageSlot;
    const auto index = static_cast<std::size_t>(slot);
    Image image{};
    if (retained)
      image = previous_.images[index];
    else if (const auto found = images_.find(resources_[index]); found != images_.end())
      image = found->second;
    if (!image)
      return Refusal::unknownImage;
    const auto [entry, inserted] = slots_.emplace(image.get(), next_.images.size());
    if (inserted)
      next_.images.push_back(std::move(image));
    next_.commands[at + 13] = static_cast<float>(entry->second);
    return Refusal::none;
  }

  Refusal append(Record record, bool retained) {
    if (next_.commands.size() > maximumFloats - commandStride)
      return Refusal::tooLong;
    for (const float field : record)
      if (!std::isfinite(field))
        return Refusal::notFinite;
    const float code = record[0];
    const auto last = next_.version == 2 ? DrawOp::backdrop : DrawOp::textRun;
    if (code < 0 || code > static_cast<float>(last) || std::floor(code) != code)
      return Refusal::operation;
    const auto at = next_.commands.size();
    next_.commands.insert(next_.commands.end(), record.begin(), record.end());
    switch (static_cast<DrawOp>(code)) {
    case DrawOp::rect:
    case DrawOp::ring:
    case DrawOp::gradient:
      return next_.version == 2 ? surface(record) : Refusal::none;
    case DrawOp::innerGlow:
    case DrawOp::backdrop:
      return light(record);
    case DrawOp::image:
    case DrawOp::glyph:
      return image(record, at, retained);
    case DrawOp::textRun:
      return text(record, retained);
    case DrawOp::layerOpen:
    case DrawOp::layerReuse:
      return open(record, at);
    case DrawOp::layerClose:
      return close(at);
    case DrawOp::glow:
    case DrawOp::line:
    case DrawOp::clip:
      return Refusal::none;
    }
    return Refusal::operation;
  }
};
} // namespace lc
