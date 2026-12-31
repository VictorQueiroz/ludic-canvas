#include "sample.hpp"

#include "curves.hpp"
#include "spring.hpp"

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>

namespace lc::engine::motion {
namespace {
constexpr double infinity = std::numeric_limits<double>::infinity();

using Reached = std::function<bool(double)>;

// Locate discontinuities on the caller clock, before fractional origins are subtracted.
double ease(const Easing &easing, const Curve &curve, double progress, const Reached &reached, double a,
            double b) {
  const auto *steps = std::get_if<StepsCurve>(&curve);
  if (!steps)
    return easing.at(progress);
  const double count = std::max(1, steps->count);
  double lo = 0, hi = count;
  while (lo < hi) {
    const double mid = lo + std::ceil((hi - lo) / 2);
    if (reached ? reached(mid == count ? b : a + (b - a) * mid / count) : progress >= mid / count)
      lo = mid;
    else
      hi = mid - 1;
  }
  return std::min(1.0, (lo + steps->jumpStart) / count);
}

struct Point2 {
  std::vector<double> value;
  std::vector<double> velocity;
};

// One run of a spec: its length in milliseconds (infinity for a spring that never settles), the
// value it ends at, and its value and velocity at a time within it.
struct Run {
  double length = 0;
  std::vector<double> end;
  std::function<Point2(double, const Reached &)> at;
};

std::vector<double> copy(std::span<const double> values) { return {values.begin(), values.end()}; }

Run timingRun(const TimingSpec &spec, std::span<const double> from, std::span<const double> to,
              const Defaults &defaults) {
  const double duration = spec.duration.value_or(defaults.duration);
  const Easing curve{spec.curve, defaults};
  return {std::max(0.0, duration), copy(to),
          [=, from = copy(from), to = copy(to)](double t, const Reached &reached) {
            if (!(duration > 0)) {
              return Point2{to, std::vector<double>(to.size(), 0.0)};
            }
            const double p = std::min(1.0, std::max(0.0, t / duration));
            const double eased = ease(curve, spec.curve, p, reached, 0, duration);
            const double slope = curve.slope(p) / duration * 1000;
            Point2 result;
            for (std::size_t i = 0; i < from.size(); ++i) {
              result.value.push_back(from[i] + (to[i] - from[i]) * eased);
              result.velocity.push_back((to[i] - from[i]) * slope);
            }
            return result;
          }};
}

Run keyframesRun(const KeyframesSpec &spec, std::span<const double> from, std::span<const double> to,
                 const Defaults &defaults) {
  auto frames = spec.frames;
  std::ranges::stable_sort(frames, {}, &Keyframe::offset);
  if (frames.empty() || frames.front().offset > 0) {
    frames.insert(frames.begin(), Keyframe{0, copy(from), {}});
  }
  if (frames.back().offset < 1) {
    frames.push_back(Keyframe{1, copy(to), {}});
  }
  const double duration = spec.duration;
  auto end = frames.back().value;
  return {std::max(0.0, duration), std::move(end), [=](double t, const Reached &reached) {
            const double p = duration > 0 ? std::min(1.0, std::max(0.0, t / duration)) : 1;
            std::size_t i = 0;
            while (i < frames.size() - 2 &&
                   (reached ? reached(frames[i + 1].offset * duration) : p >= frames[i + 1].offset)) {
              ++i;
            }
            const auto &a = frames[i];
            const auto &b = frames[i + 1];
            const double span = b.offset - a.offset;
            const double q = span > 0 ? std::min(1.0, std::max(0.0, (p - a.offset) / span)) : 1;
            const Easing curve{a.curve, defaults, DefaultCurve::linear};
            const double eased = ease(curve, a.curve, q, reached, a.offset * duration, b.offset * duration);
            const double slope = span > 0 && duration > 0 ? curve.slope(q) / (span * duration) * 1000 : 0;
            Point2 result;
            for (std::size_t k = 0; k < a.value.size(); ++k) {
              result.value.push_back(a.value[k] + (b.value[k] - a.value[k]) * eased);
              result.velocity.push_back((b.value[k] - a.value[k]) * slope);
            }
            return result;
          }};
}

Run springRun(const SpringSpec &spec, std::span<const double> from, std::span<const double> to,
              std::span<const double> v0, std::span<const double> thresholds, const Defaults &defaults,
              double speed) {
  const Oscillator motion{springParameters(spec, defaults)};
  std::vector<double> x0;
  std::vector<SettleBound> bounds;
  for (std::size_t i = 0; i < from.size(); ++i) {
    x0.push_back(from[i] - to[i]);
    auto bound = motion.bound(x0.back(), v0[i]);
    bounds.push_back({std::move(bound.displacement), thresholds[i]});
    bounds.push_back({std::move(bound.velocity), thresholds[i] * 60 / speed});
  }
  const double seconds = settleTime(bounds);
  return {seconds * 1000, copy(to), [=, to = copy(to), v0 = copy(v0)](double t, const Reached &) {
            Point2 result;
            for (std::size_t i = 0; i < x0.size(); ++i) {
              const auto [d, v] = motion.at(x0[i], v0[i], t / 1000);
              result.value.push_back(to[i] + d);
              result.velocity.push_back(v);
            }
            return result;
          }};
}

Run decayRun(const DecaySpec &spec, std::span<const double> from, std::span<const double> v0,
             std::span<const double> thresholds, double speed) {
  const double rate = std::min(0.999999, std::max(1e-6, spec.rate));
  const double log = std::log(rate);
  double length = 0;
  std::vector<double> end;
  for (std::size_t i = 0; i < from.size(); ++i) {
    const double threshold = std::min(thresholds[i] * 60 / speed, -1000 * log * thresholds[i]);
    length = std::max(length, std::abs(v0[i]) < threshold ? 0 : std::log(threshold / std::abs(v0[i])) / log);
    end.push_back(from[i] - v0[i] / 1000 / log);
  }
  return {length, std::move(end), [=, from = copy(from), v0 = copy(v0)](double t, const Reached &) {
            const double factor = std::pow(rate, t);
            Point2 result;
            for (std::size_t i = 0; i < from.size(); ++i) {
              result.value.push_back(from[i] + v0[i] / 1000 * (factor - 1) / log);
              result.velocity.push_back(v0[i] * factor);
            }
            return result;
          }};
}
Run makeRun(const Spec &spec, std::span<const double> from, std::span<const double> to,
            std::span<const double> initial, std::span<const double> limits, const Defaults &defaults) {
  const double speed = spec.modifiers.speed > 0 ? spec.modifiers.speed : 1;
  auto v0 = copy(initial);
  if (v0.empty())
    v0.resize(from.size());
  for (auto &v : v0)
    v /= speed;
  const std::vector<double> fallback(limits.empty() ? from.size() : 0, 0.001);
  if (limits.empty())
    limits = fallback;
  struct Visitor {
    std::span<const double> from, to, v0, limits;
    const Defaults &defaults;
    double speed;
    Run operator()(const TimingSpec &timing) const { return timingRun(timing, from, to, defaults); }
    Run operator()(const KeyframesSpec &keyframes) const {
      return keyframesRun(keyframes, from, to, defaults);
    }
    Run operator()(const SpringSpec &spring) const {
      return springRun(spring, from, to, v0, limits, defaults, speed);
    }
    Run operator()(const DecaySpec &decay) const { return decayRun(decay, from, v0, limits, speed); }
  };
  return std::visit(Visitor{from, to, v0, limits, defaults, speed}, spec.kind);
}
} // namespace

VectorSample sampleVector(const Spec &spec, std::span<const double> from, std::span<const double> to,
                          double elapsed, std::span<const double> initialVelocity,
                          std::span<const double> thresholds, const Defaults &defaults, double start) {
  const std::size_t n = from.size();
  const std::vector<double> zeros(n, 0.0);
  const auto &modifiers = spec.modifiers;
  const double t = (elapsed - (start + modifiers.delay)) * modifiers.speed;
  if (t < 0) {
    return {copy(from), zeros, false};
  }

  const Run motion = makeRun(spec, from, to, initialVelocity, thresholds, defaults);
  const double runs = modifiers.forever ? infinity : 1.0 + std::max(0, modifiers.repeat);
  const auto reversedAt = [&](double index) { return modifiers.autoreverse && std::fmod(index, 2) == 1; };
  const auto finish = [&] {
    return VectorSample{runs != infinity && reversedAt(runs - 1) ? motion.at(0, {}).value : motion.end, zeros,
                        true};
  };
  if (motion.length == infinity) {
    auto [value, velocity] = motion.at(t, {});
    for (auto &v : velocity) {
      v *= modifiers.speed;
    }
    return {std::move(value), std::move(velocity), false};
  }
  if (!(motion.length > 0)) {
    auto result = finish();
    result.settled = runs != infinity;
    return result;
  }
  const double speed = modifiers.speed;
  auto boundary = [&](double run, double offset = 0) {
    double position = offset == motion.length ? (run + 1) * motion.length : run * motion.length + offset;
    return start + (modifiers.delay + position / speed);
  };
  if (speed > 0 && runs != infinity && elapsed >= boundary(runs))
    return finish();
  double index = std::floor(t / motion.length);
  if (speed > 0) {
    if (index > 0 && elapsed < boundary(index))
      --index;
    else if (elapsed >= boundary(index + 1))
      ++index;
  }
  if (index >= runs)
    return finish();
  const double local = speed > 0 ? std::min(motion.length, (elapsed - boundary(index)) * speed) : 0;
  const bool reversed = reversedAt(index);
  Reached reached;
  if (speed > 0)
    reached = [&](double position) {
      return reversed ? elapsed <= boundary(index, motion.length - position)
                      : elapsed >= boundary(index, position);
    };
  auto [value, velocity] = motion.at(reversed ? motion.length - local : local, reached);
  for (auto &v : velocity) {
    v *= (reversed ? -1 : 1) * modifiers.speed;
  }
  // Add a cubic Hermite tangent to the first run. p(1-p)^2 has unit initial slope,
  // zero final slope and vanishes at both ends. Match velocity in wall-clock units.
  const auto *timing = std::get_if<TimingSpec>(&spec.kind);
  if (index == 0 && timing && timing->additive && !initialVelocity.empty() && modifiers.speed > 0) {
    const double p = local / motion.length;
    const double seconds = motion.length / modifiers.speed / 1000;
    const auto start = motion.at(0, {});
    for (std::size_t i = 0; i < n; ++i) {
      const double delta = initialVelocity[i] - start.velocity[i] * modifiers.speed;
      value[i] += delta * seconds * p * (1 - p) * (1 - p);
      velocity[i] += delta * (1 - p) * (1 - 3 * p);
    }
  }
  return {std::move(value), std::move(velocity), false};
}

double activeDuration(const Spec &spec, std::span<const double> from, std::span<const double> to,
                      std::span<const double> initialVelocity, std::span<const double> thresholds,
                      const Defaults &defaults) {
  const auto &modifiers = spec.modifiers;
  const double length = makeRun(spec, from, to, initialVelocity, thresholds, defaults).length;
  if (!(length > 0)) {
    return modifiers.forever ? infinity : modifiers.delay;
  }
  if (modifiers.forever || length == infinity || !(modifiers.speed > 0)) {
    return infinity;
  }
  return modifiers.delay + (1.0 + std::max(0, modifiers.repeat)) * length / modifiers.speed;
}

} // namespace lc::engine::motion
