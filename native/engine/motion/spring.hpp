#pragma once

// A damped harmonic oscillator in closed form, as src/motion/spring.ts.

#include "spec.hpp"

#include <span>
#include <utility>
#include <vector>

namespace lc::engine::motion {
// Converts a perceptual spring (response in milliseconds) to physical parameters with mass 1.
SpringParameters springParameters(const SpringSpec &spec, const Defaults &defaults);

// One term of a decreasing bound on a spring's displacement or velocity: (p + q·t)·e^(−λ·t).
struct Term {
  double p = 0;
  double q = 0;
  double lambda = 0;
};

struct SpringBound {
  std::vector<Term> displacement;
  std::vector<Term> velocity;
};

class Oscillator {
public:
  explicit Oscillator(const SpringParameters &parameters);
  // Displacement from the target and velocity (units per second) at `t` seconds, from x0 and v0.
  [[nodiscard]] std::pair<double, double> at(double x0, double v0, double t) const;
  [[nodiscard]] SpringBound bound(double x0, double v0) const;

private:
  enum class Damping { critical, under, over } damping_;
  double omega_ = 0;
  double zeta_ = 0;
  double a_ = 0; // underdamped decay rate
  double w_ = 0; // underdamped frequency
  double r1_ = 0;
  double r2_ = 0; // overdamped roots
};

struct SettleBound {
  std::vector<Term> terms;
  double threshold = 0;
};

// The first time, in seconds, after which every bound stays under its threshold; infinity for a
// spring without damping.
double settleTime(std::span<const SettleBound> bounds);
} // namespace lc::engine::motion
