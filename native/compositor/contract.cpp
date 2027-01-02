// What the compositor's shared parts promise, without a thread, a window or a graphics card.
#include "check.hpp"
#include "motion/channels-impl.hpp"
#include "wire.hpp"

#include <array>
#include <limits>
#include <memory>

namespace {
using lc::commandStride;
using lc::DrawOp;
using lc::Refusal;
using lc::test::expect;
using lc::test::Writer;

using Image = std::shared_ptr<int>;
struct Run {
  std::vector<int> fragments;
};
using Reader = lc::FrameReader<Image, std::shared_ptr<const Run>>;

Refusal read(const Reader::Picture &previous, const Writer &frame, Reader::Picture &next,
             const Reader::Images &images = {}, std::span<const std::uint32_t> resources = {}) {
  return Reader::read(previous, 2, frame.data, resources, images, {}, next);
}

/** Unlike the macOS host, which clears its picture, a compositor keeps the last good frame on screen. */
void refusedFrameLeavesThePrevious() {
  Reader::Picture shown, next;
  expect(read(shown, Writer{}.open(1).rect(3).close(), next) == Refusal::none);
  shown = std::move(next);
  const auto before = shown.commands;
  const float infinite = std::numeric_limits<float>::infinity();
  expect(read(shown, Writer{}.reuse(1).reuse(2), next) == Refusal::unknownLayer);
  expect(read(shown, Writer{}.reuse(1).reuse(1), next) == Refusal::duplicateLayer);
  expect(read(shown, Writer{}.open(2).rect(infinite).close(), next) == Refusal::notFinite);
  expect(read(shown, Writer{}.open(2), next) == Refusal::unclosedLayer);
  expect(read(shown, Writer{}.image(0), next) == Refusal::imageSlot);
  expect(shown.commands == before);
  expect(read(shown, Writer{}.reuse(1, 7), next) == Refusal::none);
  expect(next.commands.size() == before.size() && next.commands[2] == 7 && next.commands[commandStride + 1] == 3);
}

/** Inner glows and backdrops need their shape and a light that can be computed. */
void effectsNameTheirShape() {
  Reader::Picture shown, next;
  const auto glow = [](float sigma, float floor, float fade, float shape = 4096) {
    return Writer{}.write(DrawOp::innerGlow, {0, 0, 9, 9, 1, 1, 1, 1, 4, 4, sigma, floor, fade, shape});
  };
  const auto backdrop = [](float sigma, float shape = 4096) {
    return Writer{}.write(DrawOp::backdrop, {0, 0, 9, 9, 0, 0, 0, 1, sigma, 0, 0, 0, 0, shape});
  };
  expect(read(shown, glow(2, 0.5F, 0), next) == Refusal::none && read(shown, backdrop(2), next) == Refusal::none);
  for (const auto &frame : {glow(0, 0, 0), glow(1, 2, 0), glow(1, 0, -1), backdrop(0), backdrop(-1)})
    expect(read(shown, frame, next) == Refusal::surfaceEffect);
  expect(read(shown, glow(2, 0, 0, 0), next) == Refusal::surfaceHeader);
  expect(read(shown, backdrop(2, 0), next) == Refusal::surfaceHeader);
  expect(Reader::read(shown, 1, backdrop(2).data, {}, {}, {}, next) == Refusal::operation);
}

/** An image lives until the last frame that shows it is gone, whoever released it first. */
void framesOwnTheirImages() {
  constexpr std::array<std::uint32_t, 1> resources{5};
  Reader::Images images{{5, std::make_shared<int>(1)}};
  const std::weak_ptr<int> image = images.at(5);
  Reader::Picture shown, next;
  expect(read(shown, Writer{}.open(1).image(0).close(), next, images, resources) == Refusal::none);
  shown = std::move(next);
  images.clear();
  expect(!image.expired());
  expect(read(shown, Writer{}.image(0), next, images, resources) == Refusal::unknownImage);
  expect(read(shown, Writer{}.reuse(1), next, images) == Refusal::none);
  shown = std::move(next);
  expect(!image.expired());
  expect(read(shown, Writer{}, next) == Refusal::none);
  shown = std::move(next);
  expect(image.expired());
}

/** Text version 2 names one fragment of its run, in a new record or a retained one. */
void textNamesAFragment() {
  const Reader::Texts texts{{7, std::make_shared<const Run>(Run{{1, 2}})}};
  const auto text = [](float format, float fragment) {
    return Writer{}.open(1).write(DrawOp::textRun, {7, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, format, fragment}).close();
  };
  Reader::Picture shown, next;
  const auto submit = [&](const Writer &frame, int version = 2) {
    return Reader::read(shown, version, frame.data, {}, {}, texts, next);
  };
  expect(submit(text(0, 0)) == Refusal::none && submit(text(2, 1)) == Refusal::none);
  for (const float fragment : {0.0F, -1.0F, 1.25F, 3.0F})
    expect(submit(text(2, fragment)) == Refusal::textFragment);
  expect(submit(text(3, 1)) == Refusal::textFragment && submit(text(0, 1)) == Refusal::textFragment);
  const auto bare = Writer{}.write(DrawOp::textRun, {7, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 1});
  expect(submit(bare, 1) == Refusal::textFragment);
  expect(submit(text(2, 2)) == Refusal::none);
  shown = std::move(next);
  expect(Reader::read(shown, 2, Writer{}.reuse(1).data, {}, {}, {}, next) == Refusal::none);
  expect(next.commands[commandStride + 14] == 2 && next.text.at(7) == texts.at(7));
}

/** Motion needs only to know which layers exist, not the engine's scene. */
void motionFollowsAnyOwner() {
  using namespace lc::engine::motion;
  struct Layers {
    bool present = true;
    [[nodiscard]] std::uint32_t generation(std::uint32_t id) const { return present && id == 4 ? 1 : 0; }
  } layers;
  BasicChannels<Layers> channels(layers);
  const Channel key{4, 1, 0};
  const Change change{key, 1, 1, 0, 100, Spec{SpringSpec{.response = 300, .dampingFraction = 1}}};
  expect(channels.commit({&change, 1}, 0));
  channels.sample(100);
  const auto moving = channels.read(key);
  expect(moving && moving->value > 0 && moving->value < 100 && moving->velocity > 0);
  channels.sample(5000);
  const auto settled = channels.read(key);
  expect(settled && settled->value == 100 && settled->velocity == 0);
  layers.present = false;
  channels.sample(5001);
  expect(channels.size() == 0 && !channels.commit({&change, 1}, 5002));
}

/** What JavaScript sends arrives whole, or not at all. */
void wireRefusesWhatItCannotRead() {
  using namespace lc::compositor;
  const double none = std::numeric_limits<double>::quiet_NaN();
  const std::vector<double> commit{1, 7,    6, 250.5, 320, 200, 640, 400, 2,   1,    5, 1,   3, 9, 100, none, 12,
                                   1, 42,   2, 0,     0,   0,   2,   300, 0.8, 1,    3, 1,   900};
  const auto read = [&](std::vector<double> fields) {
    return decode({.fields = std::move(fields), .commands = {1, 2}, .pixels = {}});
  };
  const auto message = read(commit);
  const auto *decoded = message ? std::get_if<Commit>(&*message) : nullptr;
  expect(decoded != nullptr);
  if (decoded == nullptr)
    return;
  expect(decoded->sequence == 7 && decoded->base == 6 && decoded->time == 250.5 && decoded->commands.size() == 2);
  expect(decoded->size.width == 320 && decoded->size.pixelHeight == 400 && decoded->images.front() == 5);
  const auto &animation = decoded->animations.front();
  expect(animation.layer == 3 && animation.property == Property::translateX && animation.target == 100);
  expect(!animation.from && animation.velocity == 12 && animation.instantWhenReduced && animation.id == 42);
  using namespace lc::engine::motion;
  expect(animation.spec == Spec{.kind = SpringSpec{.response = 300, .dampingFraction = 0.8},
                                .modifiers = {.delay = 0, .repeat = 0, .forever = false, .autoreverse = false, .speed = 2}});
  expect(decoded->scrolls.front().axis == Axis::y && decoded->scrolls.front().limit == 900);
  // Too short at every length, and too long.
  for (std::size_t length = 0; length < commit.size(); length++)
    expect(!read({commit.begin(), commit.begin() + static_cast<std::ptrdiff_t>(length)}));
  auto longer = commit;
  longer.push_back(0);
  expect(!read(longer));
  const auto with = [&](std::size_t at, double value) {
    auto changed = commit;
    changed[at] = value;
    return read(changed).has_value();
  };
  expect(!with(0, 9) && !with(1, -1) && !with(1, 1.5) && !with(1, none) && !with(9, 1e12));
  expect(!with(13, 5) && !with(13, 15) && !with(17, 2) && !with(19, 6) && !with(6, 4e9));
}

void wireReadsSurfacesOfTheirOwn() {
  using namespace lc::compositor;
  const auto read = [](std::vector<double> fields) {
    return decode({.fields = std::move(fields), .commands = {}, .pixels = {}});
  };
  const auto omitted = read({9, 2, 4, 7});
  const auto *omit = omitted ? std::get_if<Omit>(&*omitted) : nullptr;
  expect(omit != nullptr && omit->layers == std::vector<std::uint32_t>{4, 7});
  const auto captured = read({10, 4, 1, 2, 30, 40, 1.5, 250});
  const auto *capture = captured ? std::get_if<Capture>(&*captured) : nullptr;
  expect(capture != nullptr && capture->layer == 4 && capture->x == 1 && capture->height == 40 &&
         capture->scale == 1.5F && capture->time == 250);
  const auto sketched = read({11, 1, 0, 250, 10, 20, 30, 40, 2, 1, 5, 0, 0});
  const auto *sketch = sketched ? std::get_if<Sketch>(&*sketched) : nullptr;
  expect(sketch != nullptr && sketch->picture.size.pixelHeight == 40 && sketch->picture.images.size() == 1);
  expect(!read({9, 2, 4}) && !read({10, 4, 1, 2, 30, 40, 1.5}));
}

void wireWritesEveryResult() {
  using namespace lc::compositor;
  const std::vector<Result> results{
      Accepted{3}, Refused{4, Refusal::base},
      Moved{lc::engine::motion::Event::completed, 5, Property::opacity, 6, 0.5, -1},
      Scrolled{.layer = 7, .axis = Axis::y, .offset = 8, .velocity = 9, .time = 10, .moving = true}, Failed{}};
  std::vector<double> fields;
  encode(results, fields);
  const std::vector<double> expected{1, 3, 2, 4, static_cast<double>(Refusal::base),
                                     3, static_cast<double>(lc::engine::motion::Event::completed), 5, 8, 6, 0.5, -1,
                                     4, 7, 1, 8, 9, 10, 1, 5};
  expect(fields == expected);
}
} // namespace

int main() {
  refusedFrameLeavesThePrevious();
  framesOwnTheirImages();
  textNamesAFragment();
  effectsNameTheirShape();
  motionFollowsAnyOwner();
  wireRefusesWhatItCannotRead();
  wireReadsSurfacesOfTheirOwn();
  wireWritesEveryResult();
  if (lc::test::failures == 0)
    std::puts("Compositor contract passed.");
  return lc::test::failures == 0 ? 0 : 1;
}
