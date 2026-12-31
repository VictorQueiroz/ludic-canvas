#include "motion/channels.hpp"
#include "scene.hpp"
#include <array>
using namespace lc::engine;
namespace {
bool node(Model &m, unsigned op) {
  using namespace lc::wire;
  std::array<uint8_t, Batch::size + Record::size> bytes{};
  Batch::write(bytes.data(), version, bytes.size(), 1);
  Record::write(bytes.data() + Batch::size, Record::size, op, 1, op == Kind::Create ? Host::view : 0, 0);
  return m.apply(bytes);
}
// True when a sample exists and holds exactly this value.
bool holds(const std::optional<lc::engine::motion::Pose> &pose, double value) {
  return pose && pose->value == value;
}
} // namespace
int channel_contract() {
  using namespace motion;
  namespace w = lc::wire;
  Engine engine;
  const auto root = engine.create(), sibling = engine.create();
  auto &model = *engine.model(root);
  if (!node(model, w::Kind::Create) || !node(model, w::Kind::Insert))
    return 150;
  auto &motion = *engine.channels(root);
  Channel x{1, model.generation(1), w::Style::translateX}, opacity{1, x.generation, w::Style::opacity};
  Change a{x, 1, 1, 0, 100, Spec{SpringSpec{}}}, b{opacity, 2, 2, 0, 1, Spec{TimingSpec{100, LinearCurve{}}}};
  if (!motion.commit(std::array{a, b}, 0) || motion.drain().size() != 2)
    return 151;
  motion.sample(25);
  if (!motion.drain().empty() || !holds(motion.read(opacity), 0.25) || engine.channels(sibling)->read(x))
    return 152;
  const auto visible = motion.read(x);
  if (!visible)
    return 163;
  a.id = 3;
  a.target = -4;
  if (!motion.commit({&a, 1}, 25))
    return 153;
  auto events = motion.drain();
  if (events.size() != 2 || events[0].phase != Event::interrupted || events[0].id != 1 ||
      events[1].phase != Event::started || events[1].id != 3 || events[1].pose.value != visible->value ||
      events[1].pose.velocity != visible->velocity)
    return 154;
  motion.sample(50);
  if (!holds(motion.read(opacity), 0.5) || !motion.cancel(x, 50) || motion.cancel(x, 50))
    return 155;
  motion.sample(200);
  events = motion.drain();
  if (events.size() != 2 || events[0].id != 3 || events[1].id != 2 || !holds(motion.read(opacity), 1))
    return 156;
  b.id = 4;
  b.spec = Spec{KeyframesSpec{100, {{0.5, {0.25}, {}}}}, Modifiers{0, 1, false, true}};
  b.target = 0;
  b.instantWhenReduced = true;
  if (!motion.commit({&b, 1}, 200))
    return 157;
  motion.sample(350);
  if (!holds(motion.read(opacity), 0.25))
    return 158;
  motion.reduce(true, 350);
  if (!holds(motion.read(opacity), 0) || motion.drain().size() != 2)
    return 159;
  motion.reduce(false, 400);
  a.id = 5;
  if (!motion.commit({&a, 1}, 400) || !node(model, w::Kind::Remove) || !node(model, w::Kind::Create))
    return 160;
  motion.sample(401);
  if (motion.read(x) || motion.commit({&a, 1}, 401) || motion.drain().size() != 2)
    return 161;
  const auto scroll =
      Channels::derive({3, 2}, {LinearStep{2, 1}, InterpolateStep{{0, 10}, {0, 100}}, ClampStep{0, 80}});
  return scroll.value == 70 && scroll.velocity == 40 ? 0 : 162;
}
