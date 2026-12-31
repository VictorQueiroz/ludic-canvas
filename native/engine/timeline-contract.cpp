#include "motion/timeline.hpp"
#include <array>
#include <cmath>

namespace {
// True when a sample exists and holds exactly this value.
bool holds(const std::optional<lc::engine::motion::Pose> &pose, double value) {
  return pose && pose->value == value;
}
} // namespace

int timeline_contract() {
  using namespace lc::engine;
  using namespace motion;
  namespace w = lc::wire;
  Model model;
  std::array<uint8_t, w::Batch::size + w::Record::size> bytes{};
  w::Batch::write(bytes.data(), w::version, bytes.size(), 1);
  auto change = [&](unsigned kind) {
    w::Record::write(bytes.data() + w::Batch::size, w::Record::size, kind, 1,
                     kind == w::Kind::Create ? w::Host::view : 0, 0);
    return model.apply(bytes);
  };
  if (!change(w::Kind::Create) || !change(w::Kind::Insert))
    return 170;
  Channel x{1, model.generation(1), w::Style::translateX};
  Timeline timeline(model);
  using C = Timeline::Command;
  Spec linear{TimingSpec{100, LinearCurve{}}};
  Schedule plan{150, {{"handoff", 50}}, {{x, 50, {}, 0, linear}, {x, 0, 0, 100, linear}}};
  if (!timeline.install(plan) || timeline.seek("missing", 1, 0))
    return 171;
  timeline.apply(C::play, 2, 1000);
  timeline.tick(1025);
  if (!holds(timeline.presented(x), 25))
    return 172;
  timeline.apply(C::pause, 3, 1050);
  timeline.tick(4000);
  if (!holds(timeline.presented(x), 50))
    return 173;
  timeline.seek("handoff", 4, 4000);
  timeline.apply(C::speed, 5, 4000, 2);
  timeline.apply(C::play, 6, 4000);
  timeline.tick(4025);
  if (!holds(timeline.presented(x), 25))
    return 174;
  timeline.apply(C::pause, 7, 4050);
  timeline.apply(C::pause, 8, 4200);
  auto events = timeline.drain();
  if (events.size() != 1 || events[0].sequence != 6 || events[0].position != 150)
    return 175;
  timeline.apply(C::reverse, 9, 5000);
  timeline.tick(5075);
  timeline.tick(6000);
  if (!holds(timeline.presented(x), 0) || timeline.drain().size() != 1)
    return 176;
  timeline.seek("handoff", 10, 6000);
  timeline.tick(6010);
  if (!holds(timeline.presented(x), 30))
    return 179;
  timeline.tick(6025);
  events = timeline.drain();
  if (events.size() != 1 || events[0].sequence != 10 || events[0].position != 0)
    return 180;
  timeline.apply(C::pause, 11, 6030);
  timeline.seek("handoff", 12, 6040);
  timeline.tick(6100);
  if (!holds(timeline.presented(x), 50) || !timeline.drain().empty())
    return 181;
  if (!change(w::Kind::Remove) || !change(w::Kind::Create) || timeline.presented(x))
    return 177;
  timeline.apply(C::cancel, 13, 6101);
  if (timeline.apply(C::cancel, 14, 6102) || timeline.drain().size() != 1 || timeline.install(plan))
    return 178;
  return 0;
}
