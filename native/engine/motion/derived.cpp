#include "derived.hpp"

#include <algorithm>
#include <cmath>

namespace lc::engine::motion {
namespace {
struct Step {
  Evaluated &at;
  void operator()(const LinearStep &step) const {
    at.value = at.value * step.scale + step.offset;
    at.slope *= step.scale;
  }
  void operator()(const ClampStep &step) const {
    if (at.value <= step.min || at.value >= step.max) {
      at.slope = 0;
    }
    at.value = std::clamp(at.value, step.min, step.max);
  }
  void operator()(const InterpolateStep &step) const {
    const auto &in = step.input;
    // The segment that holds the value, or the first or last one outside the stops.
    std::size_t segment = 0;
    while (segment + 2 < in.size() && at.value >= in[segment + 1]) {
      ++segment;
    }
    const double span = in[segment + 1] - in[segment];
    const double rate = span > 0 ? (step.output[segment + 1] - step.output[segment]) / span : 0;
    at.value = step.output[segment] + (at.value - in[segment]) * rate;
    at.slope *= rate;
  }
};
} // namespace

Evaluated evaluate(const Expression &expression, double input) {
  Evaluated at{input, 1};
  for (const auto &step : expression) {
    std::visit(Step{at}, step);
  }
  return at;
}

} // namespace lc::engine::motion
