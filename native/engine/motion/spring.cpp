#include "spring.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>

namespace lc::engine::motion {
SpringParameters springParameters(const SpringSpec &spec, const Defaults &defaults) {
  if (spec.physical) {
    return *spec.physical;
  }
  const double response = std::max(1e-3, spec.response.value_or(defaults.springResponse) / 1000);
  const double fraction = std::max(0.0, spec.dampingFraction.value_or(defaults.springDampingFraction));
  const double omega = 2 * std::numbers::pi / response;
  return {1, omega * omega, 2 * fraction * omega};
}

Oscillator::Oscillator(const SpringParameters &parameters)
    : omega_(std::sqrt(parameters.stiffness / parameters.mass)),
      zeta_(parameters.damping / (2 * std::sqrt(parameters.stiffness * parameters.mass))) {
  if (std::abs(zeta_ - 1) < 1e-6) {
    damping_ = Damping::critical;
  } else if (zeta_ < 1) {
    damping_ = Damping::under;
    a_ = zeta_ * omega_;
    w_ = omega_ * std::sqrt(1 - zeta_ * zeta_);
  } else {
    damping_ = Damping::over;
    const double root = omega_ * std::sqrt(zeta_ * zeta_ - 1);
    r1_ = -zeta_ * omega_ + root;
    r2_ = -zeta_ * omega_ - root;
  }
}

std::pair<double, double> Oscillator::at(double x0, double v0, double t) const {
  switch (damping_) {
  case Damping::critical: {
    const double b = v0 + omega_ * x0;
    const double e = std::exp(-omega_ * t);
    return {e * (x0 + b * t), e * (b - omega_ * (x0 + b * t))};
  }
  case Damping::under: {
    const double b = (v0 + a_ * x0) / w_;
    const double e = std::exp(-a_ * t);
    const double c = std::cos(w_ * t);
    const double s = std::sin(w_ * t);
    return {e * (x0 * c + b * s), e * ((b * w_ - a_ * x0) * c - (a_ * b + x0 * w_) * s)};
  }
  case Damping::over: {
    const double c2 = (v0 - r1_ * x0) / (r2_ - r1_);
    const double c1 = x0 - c2;
    const double e1 = std::exp(r1_ * t);
    const double e2 = std::exp(r2_ * t);
    return {c1 * e1 + c2 * e2, r1_ * c1 * e1 + r2_ * c2 * e2};
  }
  }
  return {0, 0};
}

SpringBound Oscillator::bound(double x0, double v0) const {
  switch (damping_) {
  case Damping::critical: {
    const double b = v0 + omega_ * x0;
    return {{{std::abs(x0), std::abs(b), omega_}},
            {{std::abs(b - omega_ * x0), omega_ * std::abs(b), omega_}}};
  }
  case Damping::under: {
    const double amplitude = std::hypot(x0, (v0 + a_ * x0) / w_);
    return {{{amplitude, 0, a_}}, {{omega_ * amplitude, 0, a_}}};
  }
  case Damping::over: {
    const double c2 = (v0 - r1_ * x0) / (r2_ - r1_);
    const double c1 = x0 - c2;
    return {{{std::abs(c1), 0, -r1_}, {std::abs(c2), 0, -r2_}},
            {{std::abs(r1_ * c1), 0, -r1_}, {std::abs(r2_ * c2), 0, -r2_}}};
  }
  }
  return {};
}

namespace {
double evaluate(const std::vector<Term> &terms, double t) {
  double sum = 0;
  for (const auto &[p, q, lambda] : terms) {
    sum += (p + q * t) * std::exp(-lambda * t);
  }
  return sum;
}
} // namespace

double settleTime(std::span<const SettleBound> bounds) {
  constexpr double infinity = std::numeric_limits<double>::infinity();
  double start = 0;
  for (const auto &bound : bounds) {
    for (const auto &[p, q, lambda] : bound.terms) {
      if (!(p > 0 || q > 0)) {
        continue;
      }
      if (!(lambda > 0)) {
        return infinity;
      }
      if (q > 0) {
        start = std::max(start, 1 / lambda - p / q);
      }
    }
  }
  const auto above = [&](double t) {
    return std::ranges::any_of(
        bounds, [&](const SettleBound &bound) { return evaluate(bound.terms, t) >= bound.threshold; });
  };
  // Below at its peak: the bound settled at once, or somewhere before the peak.
  if (!above(start)) {
    return above(0) ? start : 0;
  }
  double end = std::max(1.0, start * 2);
  for (int doubling = 0; above(end); ++doubling) {
    if (doubling >= 40) {
      return infinity;
    }
    end *= 2;
  }
  double low = start;
  for (int step = 0; step < 60; ++step) {
    const double middle = (low + end) / 2;
    if (above(middle)) {
      low = middle;
    } else {
      end = middle;
    }
  }
  return end;
}
} // namespace lc::engine::motion
