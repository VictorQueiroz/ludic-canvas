#pragma once

// Derived animated values: a value computed from another by a
// small serializable expression, as src/motion/expression.ts evaluates
// it. The engine evaluates it at every frame, so a derived value needs no JavaScript to follow
// its input. Each step also carries the slope, so a derived value reports a velocity.

#include <variant>
#include <vector>

namespace lc::engine::motion {
// x · scale + offset.
struct LinearStep {
  double scale = 1;
  double offset = 0;
};
// x limited to [min, max].
struct ClampStep {
  double min = 0;
  double max = 0;
};
// Piecewise linear between ascending input stops and their outputs; outside the stops it extends
// the first or last segment, as React Native's interpolate does by default.
struct InterpolateStep {
  std::vector<double> input;
  std::vector<double> output;
};
using ExpressionStep = std::variant<LinearStep, ClampStep, InterpolateStep>;
// Steps applied in order.
using Expression = std::vector<ExpressionStep>;

struct Evaluated {
  double value = 0;
  // d value / d input.
  double slope = 1;
};
Evaluated evaluate(const Expression &expression, double input);

} // namespace lc::engine::motion
