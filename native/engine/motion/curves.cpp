#include "curves.hpp"

#include <algorithm>
#include <cmath>

namespace lc::engine::motion {
namespace {
double axis(double a, double b, double t) {
  return ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
}
double axisSlope(double a, double b, double t) {
  return 3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a;
}
} // namespace

Easing::Easing(const Curve &curve, const Defaults &defaults, DefaultCurve fallback) {
  struct Visitor {
    Easing &easing;
    const Defaults &defaults;
    DefaultCurve fallback;
    void operator()(std::monostate) const {
      easing.kind_ = fallback == DefaultCurve::easeOut ? Kind::easeOut : Kind::linear;
    }
    void operator()(LinearCurve) const { easing.kind_ = Kind::linear; }
    void operator()(PlatformCurve) const {
      easing.kind_ = Kind::cubicBezier;
      easing.points_ = defaults.curve;
    }
    void operator()(const CubicBezierCurve &curve) const {
      easing.kind_ = Kind::cubicBezier;
      easing.points_ = curve.points;
    }
    void operator()(const StepsCurve &curve) const {
      easing.kind_ = Kind::steps;
      easing.steps_ = std::max(1, curve.count);
      easing.jumpStart_ = curve.jumpStart;
    }
  };
  std::visit(Visitor{*this, defaults, fallback}, curve);
  if (kind_ == Kind::cubicBezier && points_[0] == points_[1] && points_[2] == points_[3])
    kind_ = Kind::linear;
}

// The curve's parameter for an x: Newton's method, then bisection where it stalls.
double Easing::solve(double x) const {
  const auto [x1, y1, x2, y2] = points_;
  if (x1 == 1 && x2 == 0)
    return 0.5 + std::cbrt((x - 0.5) / 4);
  double low = 0, high = 1, t = x;
  for (int step = 0; high - low > 1e-12; ++step) {
    const double error = axis(x1, x2, t) - x;
    if (error == 0)
      return t;
    if (error < 0)
      low = t;
    else
      high = t;
    const double slope = axisSlope(x1, x2, t);
    const double next = step < 8 && slope != 0 ? t - error / slope : low;
    t = next > low && next < high ? next : (low + high) / 2;
  }
  return t;
}

double Easing::at(double t) const {
  switch (kind_) {
  case Kind::easeOut:
    return 1 - std::pow(1 - t, 3);
  case Kind::linear:
    return t;
  case Kind::cubicBezier:
    if (t <= 0) {
      return 0;
    }
    if (t >= 1) {
      return 1;
    }
    return axis(points_[1], points_[3], solve(t));
  case Kind::steps: {
    const double n = steps_;
    if (t >= 1) {
      return 1;
    }
    if (t <= 0) {
      return jumpStart_ ? 1 / n : 0;
    }
    return std::min(1.0, (std::floor(t * n) + (jumpStart_ ? 1 : 0)) / n);
  }
  }
  return t;
}

double Easing::slope(double t) const {
  switch (kind_) {
  case Kind::easeOut:
    return 3 * (1 - t) * (1 - t);
  case Kind::linear:
    return 1;
  case Kind::cubicBezier: {
    const double parameter = solve(std::min(1.0, std::max(0.0, t)));
    const auto [x1, y1, x2, y2] = points_;
    if (parameter == 0 && x1 == 0 && y1 == 0)
      return x2 != 0 ? y2 / x2 : y2 == 0 ? 1 : 0;
    if (parameter == 1 && x2 == 1 && y2 == 1)
      return x1 != 1 ? (1 - y1) / (1 - x1) : y1 == 1 ? 1 : 0;
    const double dx = axisSlope(points_[0], points_[2], parameter);
    return std::abs(dx) < 1e-9 ? 0 : axisSlope(points_[1], points_[3], parameter) / dx;
  }
  case Kind::steps:
    return 0;
  }
  return 1;
}
} // namespace lc::engine::motion
