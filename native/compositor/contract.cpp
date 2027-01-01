// What the compositor's shared parts promise, without a thread, a window or a graphics card.
#include "check.hpp"
#include "frame.hpp"
#include "motion/channels-impl.hpp"

#include <array>
#include <limits>
#include <memory>

namespace {
using lc::commandStride;
using lc::DrawOp;
using lc::Refusal;
using lc::test::expect;

using Image = std::shared_ptr<int>;
struct Run {
  std::vector<int> fragments;
};
using Reader = lc::FrameReader<Image, std::shared_ptr<const Run>>;

struct Writer {
  std::vector<float> data;
  Writer &write(DrawOp op, std::initializer_list<float> fields = {}) {
    const auto at = data.size();
    data.resize(at + commandStride);
    data[at] = static_cast<float>(op);
    std::ranges::copy(fields, data.begin() + static_cast<std::ptrdiff_t>(at) + 1);
    return *this;
  }
  Writer &open(float id, float x = 0, DrawOp op = DrawOp::layerOpen) {
    return write(op, {id, x, 0, 10, 10, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0});
  }
  Writer &reuse(float id, float x = 0) { return open(id, x, DrawOp::layerReuse); }
  Writer &close() { return write(DrawOp::layerClose); }
  Writer &rect(float x) { return write(DrawOp::rect, {x, 0, 1, 1, 1, 1, 1, 1}); }
  Writer &image(float slot) { return write(DrawOp::image, {0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, slot}); }
};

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
} // namespace

int main() {
  refusedFrameLeavesThePrevious();
  framesOwnTheirImages();
  textNamesAFragment();
  motionFollowsAnyOwner();
  if (lc::test::failures == 0)
    std::puts("Compositor contract passed.");
  return lc::test::failures == 0 ? 0 : 1;
}
