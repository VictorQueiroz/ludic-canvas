// A retained compositor: it keeps the last committed layers, moves them on its own clock and draws
// them. It knows no thread, window or browser. Whoever owns the graphics context calls it.
#pragma once

#include "motion/sample.hpp"

#include <array>
#include <cstdint>
#include <limits>
#include <span>
#include <unordered_map>
#include <vector>

namespace ludic::compositor {
constexpr std::size_t stride = 24;

enum class Property : std::uint8_t { opacity, translateX, translateY, scaleX, scaleY, rotation };

struct Rect {
  float left, top, right, bottom;
  [[nodiscard]] Rect intersect(const Rect &other) const;
  bool operator==(const Rect &) const = default;
};

/** Layer pixels to surface pixels, and the product of the opacities on the way. */
struct Placement {
  float a = 1, b = 0, c = 0, d = 1, x = 0, y = 0;
  float scale = 1, alpha = 1;
};

/** A value moving in closed form, so a late frame shows where it should be by now. */
class Motion {
public:
  explicit Motion(double value) : value_(value), target_(value) {}
  void start(const lc::engine::motion::Spec &spec, double from, double velocity, double target, double now);
  /** Moves to a new target from where it is, keeping its speed. */
  void retarget(const lc::engine::motion::Spec &spec, double target, double now);
  void set(double value);
  void sample(double now);
  [[nodiscard]] double value() const { return value_; }
  [[nodiscard]] double velocity() const { return velocity_; }
  [[nodiscard]] bool moving() const { return moving_; }

private:
  lc::engine::motion::Spec spec_{lc::engine::motion::SpringSpec{}};
  double from_ = 0, initial_ = 0, start_ = 0;
  double value_, velocity_ = 0, target_;
  bool moving_ = false;
};

class Compositor {
public:
  /** Creates the program and buffers in the current context. False if the shaders do not link. */
  bool initialize(std::span<const char> vertex, std::span<const char> fragment);
  /** Replaces the committed frame. A layer reference keeps the previous frame's content of that layer.
   * False leaves the previous frame on screen. */
  bool commit(std::span<const float> commands);
  void animate(std::uint32_t layer, Property property, double from, double target, double response, double damping,
               double now);
  /** Ends an animation and shows `value`. */
  void assign(std::uint32_t layer, Property property, double value);
  /** Makes the layer's vertical translation a scroll offset between 0 and `limit`. */
  void scrollable(std::uint32_t layer, double limit);
  void scrollBy(std::uint32_t layer, double delta, double now);
  /** Coasts from a speed in pixels per second, and springs back from an end. */
  void fling(std::uint32_t layer, double velocity, double now);
  /** Moves everything to `now`. True while anything still moves. */
  bool advance(double now);
  void draw(int width, int height, unsigned atlas);
  [[nodiscard]] double presented(std::uint32_t layer, Property property) const;
  [[nodiscard]] std::uint32_t quads() const { return drawn_; }
  [[nodiscard]] std::uint32_t draws() const { return draws_; }
  /** Commands of the last frame this prototype cannot draw. */
  [[nodiscard]] std::uint32_t skipped() const { return skipped_; }

private:
  struct Range {
    std::size_t start, end;
  };
  struct Scroll {
    double limit = 0;
    Motion offset{0};
    /** When a coast reaches an end of its range, which end, and how fast it still is. */
    double turnAt = std::numeric_limits<double>::infinity(), turnTo = 0, turnVelocity = 0;
  };
  using Record = std::span<const float, stride>;

  std::vector<float> commands_;
  std::unordered_map<std::uint32_t, Range> layers_;
  std::unordered_map<std::uint64_t, Motion> motions_;
  std::unordered_map<std::uint32_t, Scroll> scrolls_;

  std::vector<float> vertices_;
  std::size_t pending_ = 0;
  std::uint32_t drawn_ = 0, draws_ = 0, skipped_ = 0;
  int width_ = 0, height_ = 0;
  Rect clip_{};
  unsigned program_ = 0, vertexBuffer_ = 0;
  int viewport_ = -1;

  static std::uint64_t key(std::uint32_t layer, Property property) {
    return (std::uint64_t{layer} << 8) | static_cast<std::uint64_t>(property);
  }
  [[nodiscard]] Placement place(const Placement &parent, Record record) const;
  void primitive(const Placement &placement, Record record);
  void quad(const Placement &m, Rect box, float padding, std::span<const float, 4> color,
            std::array<float, 4> params, std::array<float, 4> shape, std::array<float, 4> uv);
  void clip(Rect rect);
  void flush();
};
} // namespace ludic::compositor
