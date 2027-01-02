#include "scene.hpp"

#include "motion/channels-impl.hpp"

#include <algorithm>
#include <cmath>
#include <set>

namespace lc::compositor {
namespace motion = engine::motion;
namespace {
// An event carries back its channel's handle, which names the layer, the property and whether the owner
// asked for events. Layer ids have 24 bits.
constexpr std::uint32_t propertyBits = 4, silent = 1U << 31U;

std::uint32_t handle(const Animation &animation) {
  return (animation.id == 0 ? silent : 0) | (animation.layer << propertyBits) |
         static_cast<std::uint32_t>(animation.property);
}
motion::Channel channel(std::uint32_t layer, Property property) {
  return {layer, 1, static_cast<std::uint32_t>(property)};
}
/** A glow that pulses, or a line whose dashes march. */
bool clocked(std::span<const float> commands) {
  for (std::size_t at = 0; at < commands.size(); at += commandStride) {
    const auto op = static_cast<DrawOp>(commands[at]);
    if ((op == DrawOp::glow && commands[at + 10] != 0) ||
        (op == DrawOp::line && commands[at + 10] > 0 && commands[at + 11] != 0))
      return true;
  }
  return false;
}
Scrolled describe(std::uint32_t layer, Axis axis, const Scroll &scroll, double time) {
  return {layer, axis, scroll.offset(), scroll.velocity(), time, scroll.moving()};
}
} // namespace

Scene::Record Scene::header(const Reader::Picture &picture, std::uint32_t layer) const {
  return std::span(picture.commands)
      .subspan(picture.layers.at(layer).start - commandStride)
      .first<commandStride>();
}

Refusal Scene::apply(const Commit &commit, const Reader::Images &images, const Reader::Texts &texts,
                     std::vector<Result> &results) {
  if (commit.sequence <= shown_ || (commit.base != 0 && commit.base != shown_))
    return Refusal::base;
  if (!std::isfinite(commit.time) || !std::isfinite(commit.size.width) || !std::isfinite(commit.size.height) ||
      commit.size.width < 0 || commit.size.height < 0 || commit.size.pixelWidth < 0 || commit.size.pixelHeight < 0)
    return Refusal::protocol;
  Reader::Picture next;
  const Reader::Picture nothing;
  const auto refusal = Reader::read(commit.base == 0 ? nothing : picture_, commit.version, commit.commands,
                                    commit.images, images, texts, next);
  if (refusal != Refusal::none)
    return refusal;

  std::set<Region> named;
  for (const auto &region : commit.scrolls)
    if (!next.layers.contains(region.layer) || !(region.limit >= 0) || !std::isfinite(region.limit) ||
        !named.emplace(region.layer, region.axis).second)
      return Refusal::scroll;
  std::set<motion::Channel> changed;
  std::vector<motion::Change> changes;
  for (const auto &animation : commit.animations) {
    const auto key = channel(animation.layer, animation.property);
    const double from = animation.from.value_or(animation.target);
    if (!changed.insert(key).second || !std::isfinite(animation.target) || !std::isfinite(from))
      return Refusal::motion;
    if (next.layers.contains(animation.layer))
      changes.push_back({key, handle(animation), std::max(animation.id, 1U), from, animation.target,
                         animation.spec, animation.velocity, animation.instantWhenReduced});
    else if (animation.spec)
      return Refusal::motion;
  }
  // The channels check the rest against the layers that are about to show.
  std::swap(picture_, next);
  if (!channels_.commit(changes, commit.time)) {
    std::swap(picture_, next);
    return Refusal::motion;
  }
  for (const auto &change : changes)
    if (!change.spec)
      channels_.forget(change.channel);
  shown_ = commit.sequence;
  size_ = commit.size;
  clocked_ = clocked(picture_.commands);
  results.emplace_back(Accepted{commit.sequence});
  regions(commit, results);
  report(results);
  return Refusal::none;
}

void Scene::regions(const Commit &commit, std::vector<Result> &results) {
  std::erase_if(scrolls_, [&](const auto &entry) {
    return std::ranges::none_of(commit.scrolls, [&](const ScrollRegion &region) {
      return Region{region.layer, region.axis} == entry.first;
    });
  });
  for (const auto &region : commit.scrolls) {
    const auto property = region.axis == Axis::x ? Property::translateX : Property::translateY;
    const double own = -header(picture_, region.layer)[static_cast<std::size_t>(property)];
    const auto [entry, added] =
        scrolls_.try_emplace({region.layer, region.axis}, own, region.limit);
    if (!added && entry->second.resize(region.limit, commit.time))
      results.emplace_back(describe(region.layer, region.axis, entry->second, commit.time));
  }
}

template <class Change>
void Scene::scroll(std::uint32_t layer, Axis axis, double time, std::vector<Result> &results, const Change &change) {
  const auto found = scrolls_.find({layer, axis});
  if (found == scrolls_.end() || !std::isfinite(time))
    return;
  change(found->second);
  results.emplace_back(describe(layer, axis, found->second, time));
}

void Scene::input(const ScrollBy &input, std::vector<Result> &results) {
  if (std::isfinite(input.distance))
    scroll(input.layer, input.axis, input.time, results,
           [&](Scroll &scroll) { scroll.moveBy(input.distance, input.time); });
}

void Scene::input(const ScrollTo &input, std::vector<Result> &results) {
  if (std::isfinite(input.offset))
    scroll(input.layer, input.axis, input.time, results,
           [&](Scroll &scroll) { scroll.moveTo(input.offset, input.time); });
}

void Scene::input(const Fling &input, std::vector<Result> &results) {
  if (std::isfinite(input.velocity))
    scroll(input.layer, input.axis, input.time, results,
           [&](Scroll &scroll) { reduced_ ? scroll.stop(input.time) : scroll.fling(input.velocity, input.time); });
}

void Scene::input(const ReduceMotion &input, std::vector<Result> &results) {
  if (!std::isfinite(input.time))
    return;
  reduced_ = input.enabled;
  channels_.reduce(input.enabled, input.time);
  report(results);
  for (auto &[region, scroll] : scrolls_)
    if (reduced_ && scroll.moving()) {
      scroll.stop(input.time);
      results.emplace_back(describe(region.first, region.second, scroll, input.time));
    }
}

void Scene::advance(double now, std::vector<Result> &results) {
  channels_.sample(now);
  report(results);
  for (auto &[region, scroll] : scrolls_) {
    if (!scroll.moving())
      continue;
    scroll.advance(now);
    if (!scroll.moving())
      results.emplace_back(describe(region.first, region.second, scroll, now));
  }
}

void Scene::clear() {
  picture_ = {};
  clocked_ = false;
  scrolls_.clear();
  omitted_.clear();
  channels_.sample(0);
  channels_.drain();
}

void Scene::report(std::vector<Result> &results) {
  for (const auto &event : channels_.drain())
    if ((event.handle & silent) == 0)
      results.emplace_back(Moved{event.phase, event.handle >> propertyBits,
                                 static_cast<Property>(event.handle & ((1U << propertyBits) - 1)), event.id,
                                 event.pose.value, event.pose.velocity});
}

bool Scene::moving() const {
  return clocked_ || channels_.moving() ||
         std::ranges::any_of(scrolls_, [](const auto &entry) { return entry.second.moving(); });
}

float Scene::value(Record header, Property property) const {
  const auto layer = static_cast<std::uint32_t>(header[1]);
  if (property == Property::translateX || property == Property::translateY)
    if (const auto found = scrolls_.find({layer, property == Property::translateX ? Axis::x : Axis::y});
        found != scrolls_.end())
      return static_cast<float>(-found->second.offset());
  if (const auto pose = channels_.read(channel(layer, property)))
    return static_cast<float>(pose->value);
  return header[static_cast<std::size_t>(property)];
}

std::optional<float> Scene::presented(std::uint32_t layer, Property property) const {
  if (!picture_.layers.contains(layer))
    return {};
  return value(header(picture_, layer), property);
}
} // namespace lc::compositor
