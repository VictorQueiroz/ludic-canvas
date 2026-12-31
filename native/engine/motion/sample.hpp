#pragma once

#include "spec.hpp"

#include <optional>
#include <span>
#include <vector>

namespace lc::engine::motion {
struct VectorSample {
  std::vector<double> value;
  std::vector<double> velocity; // units per second
  bool settled = false;
};

// Samples a spec between component vectors `from` and `to`, `elapsed` milliseconds after it
// started, with the velocity (units per second) the value had when it started. Without
// thresholds every component settles within 0.001.
VectorSample sampleVector(const Spec &spec, std::span<const double> from, std::span<const double> to,
                          double elapsed, std::span<const double> initialVelocity = {},
                          std::span<const double> thresholds = {}, const Defaults &defaults = {},
                          double start = 0);

// How long a spec runs from its start, delay, repeats and speed included, until it rests: a spring
// until it settles, computed in closed form. Infinity for one that never rests (a spring without
// damping, `repeat: 'forever'`, or no speed). Sampling at or after it gives the settled value.
double activeDuration(const Spec &spec, std::span<const double> from, std::span<const double> to,
                      std::span<const double> initialVelocity = {}, std::span<const double> thresholds = {},
                      const Defaults &defaults = {});

} // namespace lc::engine::motion
