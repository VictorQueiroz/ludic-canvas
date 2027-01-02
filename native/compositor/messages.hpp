// Everything that crosses between an application's thread and its compositor. Each message owns its data,
// so it can wait in a queue. Times are milliseconds on a clock both sides read. It should start near zero:
// pulses and dashes reach the shader as 32-bit seconds.
#pragma once

#include "frame.hpp"
#include "motion/channels.hpp"
#include "run.hpp"

#include <cstdint>
#include <memory>
#include <optional>
#include <variant>
#include <vector>

namespace lc::compositor {
/** What an animation can move. Each value is the property's field in a layer's header. */
enum class Property : std::uint8_t {
  anchorX = 6,
  anchorY,
  opacity,
  translateX,
  translateY,
  scaleX,
  scaleY,
  rotation,
  cornerRadius
};
enum class Axis : std::uint8_t { x, y };

/** Starts motion, or retargets it from where it is. Without a spec it ends the motion, and the layer shows
 * its own value again: the same contract as LayerAnimation in src/platform/contracts.ts. */
struct Animation {
  std::uint32_t layer = 0;
  Property property = Property::opacity;
  double target = 0;
  std::optional<engine::motion::Spec> spec = std::nullopt;
  /** Used only when nothing moves or holds the property yet. Defaults to the target. */
  std::optional<double> from = std::nullopt;
  /** Units per second. Defaults to the speed of the motion this replaces. */
  std::optional<double> velocity = std::nullopt;
  /** With reduced motion, show the target at once. */
  bool instantWhenReduced = false;
  /** Zero asks for no events. */
  std::uint32_t id = 0;
};

/** A layer whose translation on one axis is a scroll offset. It starts at the header's own translation. */
struct ScrollRegion {
  std::uint32_t layer = 0;
  Axis axis = Axis::y;
  double limit = 0;
};

/** The size that drawing coordinates fill, and the pixels behind it. */
struct Size {
  float width = 0, height = 0;
  int pixelWidth = 0, pixelHeight = 0;
};

/** One picture and the motion that starts with it. They apply together or not at all. */
struct Commit {
  /** Rises with every commit, from 1. */
  std::uint64_t sequence = 0;
  /** The commit that layer references mean. Zero stands alone, and holds every layer in full. */
  std::uint64_t base = 0;
  double time = 0;
  Size size;
  int version = 2;
  std::vector<float> commands;
  /** Image ids, in the order of the commands' image slots. */
  std::vector<std::uint32_t> images;
  std::vector<Animation> animations;
  /** All regions of this picture. One that is missing ends, with its motion. */
  std::vector<ScrollRegion> scrolls;
};

/** Pixels for later commits, premultiplied RGBA from the top left. */
struct AddImage {
  std::uint32_t id = 0;
  int width = 0, height = 0;
  std::vector<std::uint8_t> pixels;
  /** A texture of the painter's context that already holds the pixels. The painter takes it over. */
  std::uint32_t texture = 0;
};
/** No later commit names this image in full. Pictures that already show it keep it. */
struct ReleaseImage {
  std::uint32_t id = 0;
};

/** A run for later commits, under an id that no other run has had. */
struct AddText {
  std::uint32_t id = 0;
  std::shared_ptr<const Run> run;
};
/** As ReleaseImage. */
struct ReleaseText {
  std::uint32_t id = 0;
};

/** Input. It can come from any thread, so it may meet a commit that has just removed its region. It then
 * has no effect. */
struct ScrollBy {
  std::uint32_t layer = 0;
  Axis axis = Axis::y;
  double distance = 0, time = 0;
};
struct ScrollTo {
  std::uint32_t layer = 0;
  Axis axis = Axis::y;
  double offset = 0, time = 0;
};
struct Fling {
  std::uint32_t layer = 0;
  Axis axis = Axis::y;
  /** Pixels per second. */
  double velocity = 0, time = 0;
};
/** The person's preference. Scrolling then stops instead of coasting. */
struct ReduceMotion {
  bool enabled = false;
  double time = 0;
};
/** Leaves layers out of the picture from now on, because they show on surfaces of their own. Each message
 * replaces the one before. */
struct Omit {
  std::vector<std::uint32_t> layers;
};
/** Draws part of one layer alone, at the top left of the surface, as it is without its own placement and
 * opacity. It takes the place of the picture until the next `Present`, and what is around the part then is undefined. Nothing happens if there is no such layer. */
struct Capture {
  std::uint32_t layer = 0;
  /** In the layer's own coordinates. */
  float x = 0, y = 0, width = 0, height = 0;
  /** Pixels for each pixel the picture would have. */
  float scale = 1;
  double time = 0;
};
/** Draws a picture once, at the top left of the surface, for a host that keeps its pixels elsewhere: the tiles of
 * a scroller. It takes the place of the retained picture as a `Capture` does, and nothing builds on it. A result
 * refuses sequence zero if it cannot be read. */
struct Sketch {
  Commit picture;
};
/** Show the state at a time. A host with a display clock sends one for each refresh. */
struct Present {
  double time = 0;
};

using Message =
    std::variant<Commit, AddImage, ReleaseImage, AddText, ReleaseText, ScrollBy, ScrollTo, Fling, ReduceMotion, Omit,
                 Capture, Sketch, Present>;

struct Accepted {
  std::uint64_t sequence = 0;
  bool operator==(const Accepted &) const = default;
};
/** Nothing of this commit applied. The picture before it stays, and every commit built on this one is
 * refused too, until one with base zero arrives. */
struct Refused {
  std::uint64_t sequence = 0;
  Refusal reason = Refusal::none;
  bool operator==(const Refused &) const = default;
};
struct Moved {
  engine::motion::Event::Phase phase = engine::motion::Event::started;
  std::uint32_t layer = 0;
  Property property = Property::opacity;
  std::uint32_t id = 0;
  double value = 0, velocity = 0;
  bool operator==(const Moved &) const = default;
};
/** A region changed course, or came to rest. With the region's limit, these values give its offset at every
 * later time. */
struct Scrolled {
  std::uint32_t layer = 0;
  Axis axis = Axis::y;
  double offset = 0, velocity = 0, time = 0;
  bool moving = false;
  bool operator==(const Scrolled &) const = default;
};
/** The graphics context is gone or never worked. Nothing more will be drawn. */
struct Failed {
  bool operator==(const Failed &) const = default;
};
using Result = std::variant<Accepted, Refused, Moved, Scrolled, Failed>;
} // namespace lc::compositor
