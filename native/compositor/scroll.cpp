#include "scroll.hpp"

#include "motion/sample.hpp"

#include <algorithm>
#include <cmath>

namespace lc::compositor {
namespace motion = engine::motion;
namespace {
constexpr double decay = 0.998; // per millisecond, as src/platform/touch-glide.ts
constexpr motion::SpringSpec rubberBand{.response = 350, .dampingFraction = 1};
} // namespace

Scroll::Scroll(double offset, double limit) : limit_(limit), value_(std::clamp(offset, 0.0, limit)) {}

void Scroll::run(const motion::Spec &spec, double from, double velocity, double target, double now) {
  spec_ = spec;
  from_ = value_ = from;
  initial_ = velocity_ = velocity;
  target_ = target;
  start_ = now;
  moving_ = true;
  turnAt_ = never;
}

bool Scroll::resize(double limit, double now) {
  const bool moved = moving_;
  advance(now);
  const bool settled = moved && !moving_;
  if (limit == limit_)
    return settled;
  limit_ = limit;
  if (!moving_ && value_ <= limit_)
    return settled;
  fling(velocity_, now);
  return true;
}

void Scroll::moveTo(double offset, double now) {
  advance(now);
  value_ = std::clamp(offset, 0.0, limit_);
  velocity_ = 0;
  moving_ = false;
  turnAt_ = never;
}

void Scroll::moveBy(double distance, double now) {
  advance(now);
  moveTo(value_ + distance, now);
}

void Scroll::fling(double velocity, double now) {
  advance(now);
  const double from = value_, edge = std::clamp(from, 0.0, limit_);
  // There is nothing to coast through beyond an end, or when leaving from it.
  if (from != edge || (velocity < 0 && from <= 0) || (velocity > 0 && from >= limit_)) {
    run({rubberBand}, from, velocity, edge, now);
    return;
  }
  run({motion::DecaySpec{.rate = decay}}, from, velocity, from, now);
  if (velocity == 0)
    return;
  // The end is reached at an exact time, not at whichever frame first sees it passed. Every clock that
  // samples this coast then agrees, however many frames it draws.
  const double end = velocity < 0 ? 0 : limit_;
  const double left = 1 + ((end - from) * 1000 * std::log(decay) / velocity);
  if (left <= 0)
    return;
  turnAt_ = now + (std::log(left) / std::log(decay));
  turnTo_ = end;
  turnVelocity_ = velocity * left;
}

void Scroll::advance(double now) {
  if (!moving_)
    return;
  if (now >= turnAt_)
    run({rubberBand}, turnTo_, turnVelocity_, turnTo_, turnAt_);
  const auto sample =
      motion::sampleVector(spec_, {&from_, 1}, {&target_, 1}, std::max(0.0, now - start_), {&initial_, 1});
  value_ = sample.value.front();
  velocity_ = sample.velocity.front();
  // A coast that stops just short of its end has still reached the end.
  moving_ = !sample.settled || turnAt_ != never;
}
} // namespace lc::compositor
