#pragma once

// Timing curves: the eased progress and its slope, as src/motion/curves.ts.

#include "spec.hpp"

namespace lc::engine::motion {
enum class DefaultCurve { easeOut, linear };

class Easing {
public:
  // An unset curve takes `fallback`: the cubic ease-out for timing specs, linear for keyframes.
  Easing(const Curve &curve, const Defaults &defaults, DefaultCurve fallback = DefaultCurve::easeOut);
  // `t` is progress from 0 to 1.
  [[nodiscard]] double at(double t) const;
  [[nodiscard]] double slope(double t) const;

private:
  [[nodiscard]] double solve(double x) const;
  enum class Kind { easeOut, linear, cubicBezier, steps } kind_;
  std::array<double, 4> points_{};
  int steps_ = 1;
  bool jumpStart_ = false;
};
} // namespace lc::engine::motion
