#include "wire.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

namespace lc::compositor {
namespace motion = engine::motion;
namespace {
class Fields {
public:
  explicit Fields(std::span<const double> fields) : left_(fields) {}
  /** Everything was there, in range, and nothing is left. */
  [[nodiscard]] bool complete() const { return good_ && left_.empty(); }
  [[nodiscard]] bool good() const { return good_; }
  void reject() { good_ = false; }

  double number() {
    if (left_.empty()) {
      good_ = false;
      return 0;
    }
    const double value = left_.front();
    left_ = left_.subspan(1);
    return value;
  }
  std::optional<double> optional() {
    const double value = number();
    return std::isnan(value) ? std::nullopt : std::optional(value);
  }
  template <class Whole = std::uint32_t> Whole whole(Whole limit = std::numeric_limits<Whole>::max()) {
    const double value = number();
    // A 64-bit limit rounds up, so it is excluded.
    constexpr double exact = 9007199254740992;
    good_ = good_ && value >= 0 && value <= static_cast<double>(limit) && value < exact && value == std::trunc(value);
    return good_ ? static_cast<Whole>(value) : Whole{};
  }
  bool flag() { return whole(1) != 0; }
  /** Calls a function for each item of a list. */
  template <class Read> void list(const Read &read) {
    for (auto left = whole(); left > 0 && good_; left--)
      read();
  }

private:
  std::span<const double> left_;
  bool good_ = true;
};

Axis axis(Fields &fields) { return fields.flag() ? Axis::y : Axis::x; }

motion::Curve curve(Fields &fields) {
  switch (fields.whole()) {
  case 0:
    return std::monostate{};
  case 1:
    return motion::LinearCurve{};
  case 2:
    return motion::PlatformCurve{};
  case 3: {
    motion::CubicBezierCurve bezier{};
    for (auto &point : bezier.points)
      point = fields.number();
    return bezier;
  }
  case 4: {
    const auto count = fields.whole(std::numeric_limits<int>::max());
    return motion::StepsCurve{.count = count, .jumpStart = fields.flag()};
  }
  default:
    fields.reject();
    return std::monostate{};
  }
}

std::optional<motion::Spec> spec(Fields &fields) {
  const auto kind = fields.whole();
  if (kind == 0)
    return {};
  motion::Modifiers modifiers;
  modifiers.delay = fields.number();
  const auto repeat = fields.optional();
  modifiers.forever = !repeat;
  modifiers.repeat = static_cast<int>(std::clamp(repeat.value_or(0), 0.0, 1e9));
  modifiers.autoreverse = fields.flag();
  modifiers.speed = fields.number();
  switch (kind) {
  case 1: {
    motion::TimingSpec timing;
    timing.duration = fields.optional();
    timing.curve = curve(fields);
    timing.additive = fields.flag();
    return motion::Spec{.kind = timing, .modifiers = modifiers};
  }
  case 2: {
    motion::SpringSpec spring;
    spring.response = fields.optional();
    spring.dampingFraction = fields.optional();
    return motion::Spec{.kind = spring, .modifiers = modifiers};
  }
  case 3: {
    motion::SpringParameters physical;
    physical.mass = fields.number();
    physical.stiffness = fields.number();
    physical.damping = fields.number();
    return motion::Spec{.kind = motion::SpringSpec{.physical = physical}, .modifiers = modifiers};
  }
  case 4: {
    motion::KeyframesSpec keyframes;
    keyframes.duration = fields.number();
    fields.list([&] {
      motion::Keyframe frame;
      frame.offset = fields.number();
      frame.value = {fields.number()};
      frame.curve = curve(fields);
      keyframes.frames.push_back(std::move(frame));
    });
    return motion::Spec{.kind = std::move(keyframes), .modifiers = modifiers};
  }
  case 5:
    return motion::Spec{.kind = motion::DecaySpec{.rate = fields.number()}, .modifiers = modifiers};
  default:
    fields.reject();
    return {};
  }
}

Animation animation(Fields &fields) {
  Animation animation{.layer = fields.whole()};
  const auto property = fields.whole(static_cast<std::uint32_t>(Property::cornerRadius));
  if (property < static_cast<std::uint32_t>(Property::anchorX))
    fields.reject();
  else
    animation.property = static_cast<Property>(property);
  animation.target = fields.number();
  animation.from = fields.optional();
  animation.velocity = fields.optional();
  animation.instantWhenReduced = fields.flag();
  animation.id = fields.whole();
  animation.spec = spec(fields);
  return animation;
}

Commit commit(Fields &fields, std::vector<float> &&commands) {
  Commit commit;
  commit.sequence = fields.whole<std::uint64_t>();
  commit.base = fields.whole<std::uint64_t>();
  commit.time = fields.number();
  commit.size.width = static_cast<float>(fields.number());
  commit.size.height = static_cast<float>(fields.number());
  commit.size.pixelWidth = fields.whole(std::numeric_limits<int>::max());
  commit.size.pixelHeight = fields.whole(std::numeric_limits<int>::max());
  commit.version = fields.whole(std::numeric_limits<int>::max());
  fields.list([&] { commit.images.push_back(fields.whole()); });
  fields.list([&] { commit.animations.push_back(animation(fields)); });
  fields.list([&] {
    ScrollRegion region{.layer = fields.whole(), .axis = axis(fields)};
    region.limit = fields.number();
    commit.scrolls.push_back(region);
  });
  commit.commands = std::move(commands);
  return commit;
}

AddImage image(Fields &fields, std::vector<std::uint8_t> &&pixels) {
  AddImage image;
  image.id = fields.whole();
  image.width = fields.whole(std::numeric_limits<int>::max());
  image.height = fields.whole(std::numeric_limits<int>::max());
  image.texture = fields.whole();
  image.pixels = std::move(pixels);
  return image;
}

Message message(Fields &fields, std::vector<float> &&commands, std::vector<std::uint8_t> &&pixels) {
  switch (fields.whole()) {
  case 1:
    return commit(fields, std::move(commands));
  case 2:
    return image(fields, std::move(pixels));
  case 3:
    return ReleaseImage{fields.whole()};
  case 4: {
    ScrollBy input{.layer = fields.whole(), .axis = axis(fields)};
    input.distance = fields.number();
    input.time = fields.number();
    return input;
  }
  case 5: {
    ScrollTo input{.layer = fields.whole(), .axis = axis(fields)};
    input.offset = fields.number();
    input.time = fields.number();
    return input;
  }
  case 6: {
    Fling input{.layer = fields.whole(), .axis = axis(fields)};
    input.velocity = fields.number();
    input.time = fields.number();
    return input;
  }
  case 7: {
    ReduceMotion input{.enabled = fields.flag()};
    input.time = fields.number();
    return input;
  }
  case 8:
    return Present{fields.number()};
  case 9: {
    Omit omit;
    fields.list([&] { omit.layers.push_back(fields.whole()); });
    return omit;
  }
  case 10: {
    Capture capture{.layer = fields.whole()};
    for (float *field : {&capture.x, &capture.y, &capture.width, &capture.height, &capture.scale})
      *field = static_cast<float>(fields.number());
    capture.time = fields.number();
    return capture;
  }
  case 11:
    return Sketch{commit(fields, std::move(commands))};
  default:
    fields.reject();
    return Present{};
  }
}

struct Encoder {
  std::vector<double> &out;
  void operator()(const Accepted &result) const { put({1, static_cast<double>(result.sequence)}); }
  void operator()(const Refused &result) const {
    put({2, static_cast<double>(result.sequence), static_cast<double>(result.reason)});
  }
  void operator()(const Moved &result) const {
    put({3, static_cast<double>(result.phase), static_cast<double>(result.layer),
         static_cast<double>(result.property), static_cast<double>(result.id), result.value, result.velocity});
  }
  void operator()(const Scrolled &result) const {
    put({4, static_cast<double>(result.layer), static_cast<double>(result.axis), result.offset, result.velocity,
         result.time, result.moving ? 1.0 : 0.0});
  }
  void operator()(const Failed & /*result*/) const { put({5}); }

private:
  void put(std::initializer_list<double> fields) const { out.insert(out.end(), fields); }
};
} // namespace

std::optional<Message> decode(Packet packet) {
  Fields fields(packet.fields);
  auto decoded = message(fields, std::move(packet.commands), std::move(packet.pixels));
  if (!fields.complete())
    return {};
  return decoded;
}

void encode(std::span<const Result> results, std::vector<double> &fields) {
  for (const auto &result : results)
    std::visit(Encoder{fields}, result);
}
} // namespace lc::compositor
