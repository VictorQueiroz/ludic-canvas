#include "motion/sample.hpp"
#include <array>
#include <cmath>

namespace {
using Pair = std::array<double, 2>;
struct Expected {
  double clock;
  Pair value, velocity;
  bool settled;
};
struct Track {
  lc::engine::motion::Spec spec;
  double start;
  Pair from, to, velocity, limits;
  double duration;
  std::vector<Expected> samples;
};
} // namespace

int motion_contract() {
  using namespace lc::engine::motion;
  const auto tracks = std::to_array<Track>({
#include "motion-vectors.inc"
  });
  int code = 100;
  for (const auto &t : tracks) {
    const double length = activeDuration(t.spec, t.from, t.to, t.velocity, t.limits);
    if (!(length == t.duration || std::abs(length - t.duration) < 1e-8))
      return code;
    for (const auto &s : t.samples) {
      const auto got = sampleVector(t.spec, t.from, t.to, s.clock, t.velocity, t.limits, {}, t.start);
      if (got.settled != s.settled)
        return code + 1;
      for (int k = 0; k < 2; ++k) {
        const double tolerance = s.settled ? 0 : k == 0 ? 1e-8 : 1e-10;
        if (!(std::abs(got.value.at(k) - s.value[k]) <= tolerance))
          return code + 2;
        if (!(std::abs(got.velocity.at(k) - s.velocity[k]) <= tolerance * 100))
          return code + 3;
      }
    }
    code += 4;
  }
  return 0;
}
