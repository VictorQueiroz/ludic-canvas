#pragma once

// Animation specs: the C++ counterpart of src/motion/spec.ts.

#include <array>
#include <optional>
#include <variant>
#include <vector>

namespace lc::engine::motion {
// Timing curves. An unset curve (std::monostate) is the spec's default: cubic ease-out for a
// timing spec, linear for a keyframe segment.
struct LinearCurve {
  bool operator==(const LinearCurve &) const = default;
};
// The host's curve, from the motion preferences.
struct PlatformCurve {
  bool operator==(const PlatformCurve &) const = default;
};
struct CubicBezierCurve {
  std::array<double, 4> points; // x1, y1, x2, y2
  bool operator==(const CubicBezierCurve &) const = default;
};
// CSS steps(count, jump-end) or steps(count, jump-start).
struct StepsCurve {
  int count = 1;
  bool jumpStart = false;
  bool operator==(const StepsCurve &) const = default;
};
using Curve = std::variant<std::monostate, LinearCurve, PlatformCurve, CubicBezierCurve, StepsCurve>;

struct Modifiers {
  double delay = 0; // milliseconds
  int repeat = 0;   // runs after the first
  bool forever = false;
  bool autoreverse = false;
  double speed = 1;
  bool operator==(const Modifiers &) const = default;
};

// A fixed duration along a curve. No duration means the platform's.
struct TimingSpec {
  std::optional<double> duration = std::nullopt; // milliseconds
  Curve curve = std::monostate{};
  bool additive = false; // Retarget with the incoming velocity.
  bool operator==(const TimingSpec &) const = default;
};

struct SpringParameters {
  double mass = 1;
  double stiffness = 0;
  double damping = 0;
  bool operator==(const SpringParameters &) const = default;
};

// A spring given perceptually (response in milliseconds and damping fraction, either one
// defaulting to the platform's) or physically.
struct SpringSpec {
  std::optional<double> response = std::nullopt;
  std::optional<double> dampingFraction = std::nullopt;
  std::optional<SpringParameters> physical = std::nullopt;
  bool operator==(const SpringSpec &) const = default;
};

struct Keyframe {
  double offset = 0; // 0..1 of the duration
  std::vector<double> value;
  Curve curve = std::monostate{}; // shapes the segment that starts at this frame
  bool operator==(const Keyframe &) const = default;
};

struct KeyframesSpec {
  double duration = 0;
  std::vector<Keyframe> frames;
  bool operator==(const KeyframesSpec &) const = default;
};

// Starts at the initial velocity and slows by `rate` per millisecond; ignores the target.
struct DecaySpec {
  double rate = 0.998;
  bool operator==(const DecaySpec &) const = default;
};

struct Spec {
  std::variant<TimingSpec, SpringSpec, KeyframesSpec, DecaySpec> kind;
  Modifiers modifiers{};
  bool operator==(const Spec &) const = default;
};

inline bool carriesVelocity(const Spec &spec) {
  if (const auto *timing = std::get_if<TimingSpec>(&spec.kind)) {
    return timing->additive;
  }
  return std::holds_alternative<SpringSpec>(spec.kind) || std::holds_alternative<DecaySpec>(spec.kind);
}

// The platform values 'platform' and a parameterless spring read.
struct Defaults {
  double duration = 250;
  std::array<double, 4> curve{0.25, 0.1, 0.25, 1.0};
  double springResponse = 500;
  double springDampingFraction = 1;
};
} // namespace lc::engine::motion
