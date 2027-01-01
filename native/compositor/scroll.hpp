#pragma once

#include "motion/spec.hpp"

#include <limits>

namespace lc::compositor {
/** One scroll offset between 0 and a limit. Coasting and the bounce at an end are closed formulas of
 * time, in milliseconds, so a late frame shows where the content should be by now. Whoever knows the
 * offset, speed and time of the last change can compute every later position. */
class Scroll {
public:
  Scroll(double offset, double limit);
  /** The content or its window changed size. Past the new end, it springs back. Returns whether the region
   * changed course or came to rest. */
  bool resize(double limit, double now);
  void moveTo(double offset, double now);
  void moveBy(double distance, double now);
  /** Rests where it is, or at the end it has passed. */
  void stop(double now) { moveBy(0, now); }
  /** Coasts from a speed in pixels per second. At an end, or past it, it springs back. */
  void fling(double velocity, double now);
  void advance(double now);
  [[nodiscard]] double offset() const { return value_; }
  [[nodiscard]] double velocity() const { return velocity_; }
  [[nodiscard]] double limit() const { return limit_; }
  [[nodiscard]] bool moving() const { return moving_; }

private:
  static constexpr double never = std::numeric_limits<double>::infinity();
  double limit_;
  double value_, velocity_ = 0;
  bool moving_ = false;
  engine::motion::Spec spec_{};
  double from_ = 0, initial_ = 0, target_ = 0, start_ = 0;
  /** When a coast reaches an end, which end, and how fast it still is. */
  double turnAt_ = never, turnTo_ = 0, turnVelocity_ = 0;

  void run(const engine::motion::Spec &spec, double from, double velocity, double target, double now);
};
} // namespace lc::compositor
