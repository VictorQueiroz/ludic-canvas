#include "root-model.hpp"

#include <algorithm>
#include <cmath>

namespace lc::compositor {
namespace {
/** As src/runtime/scroll-thumb.ts. */
constexpr double track = 14, barWidth = 8, barInset = 2, shortestBar = 20;
constexpr double restTime = 500, fadeTime = 250;
/** One line of a mouse wheel, as src/platform/pointer.ts. */
constexpr double line = 32;

double limit(const ScrollArea &region) { return std::max(0.0, region.content - region.viewport.height); }

/** In points. Without a scrollbar the height is zero. */
Box bar(const ScrollArea &region, double offset) {
  const auto &view = region.viewport;
  const double most = limit(region);
  if (most <= 1)
    return {};
  const double length = std::min(view.height, std::max(shortestBar, view.height * view.height / region.content));
  const double start = (view.height - length) * std::clamp(offset / most, 0.0, 1.0);
  return {view.x + view.width - ((track + barWidth) / 2), view.y + start + barInset, barWidth,
          length - (2 * barInset)};
}
} // namespace

const ScrollArea *RootModel::region(std::uint32_t layer) const {
  const auto found = std::ranges::find(regions_, layer, &ScrollArea::layer);
  return found == regions_.end() ? nullptr : &*found;
}

const ScrollArea *RootModel::region(const Point &at) const {
  const auto found = std::ranges::find_if(regions_, [&](const auto &each) { return each.viewport.contains(at); });
  return found == regions_.end() ? nullptr : &*found;
}

double RootModel::offset(std::uint32_t layer) const {
  const auto found = shown_.offsets.find(layer);
  return found == shown_.offsets.end() ? 0 : found->second / scale_;
}

double RootModel::opacity(std::uint32_t layer, double now) const {
  if (held_ == layer)
    return 1;
  const auto found = bars_.find(layer);
  return found == bars_.end() ? 0 : std::clamp((found->second.since + restTime + fadeTime - now) / fadeTime, 0.0, 1.0);
}

void RootModel::settle() {
  for (; !waiting_.empty() && waiting_.front().first <= shown_.sequence; waiting_.pop_front()) {
    places_.clear();
    for (const auto &each : waiting_.front().second)
      places_[each.key] = each;
  }
}

void RootModel::place(std::uint64_t sequence, std::vector<FieldSpot> fields) {
  const std::scoped_lock lock(mutex_);
  waiting_.emplace_back(sequence, std::move(fields));
  settle();
}

void RootModel::regions(std::vector<ScrollArea> regions) {
  const std::scoped_lock lock(mutex_);
  regions_ = std::move(regions);
  std::erase_if(bars_, [&](const auto &entry) { return region(entry.first) == nullptr; });
  if (region(held_) == nullptr)
    held_ = 0;
}

void RootModel::scale(double scale) {
  const std::scoped_lock lock(mutex_);
  scale_ = scale;
}

void RootModel::show(Shown shown, double now) {
  const std::scoped_lock lock(mutex_);
  shown_ = std::move(shown);
  settle();
  for (const auto &each : regions_) {
    const double at = offset(each.layer);
    const auto [entry, added] = bars_.try_emplace(each.layer, Bar{at, now});
    // Visible while it moves, and for a moment after that.
    if (!added && entry->second.offset != at)
      entry->second = {at, now};
  }
}

std::optional<Point> RootModel::field(std::uint32_t key) const {
  const std::scoped_lock lock(mutex_);
  const auto found = places_.find(key);
  if (found == places_.end())
    return {};
  const auto &[id, layer, at] = found->second;
  return Point{at.x, at.y - offset(layer)};
}

std::vector<Scrollbar> RootModel::bars(double now) const {
  const std::scoped_lock lock(mutex_);
  std::vector<Scrollbar> result;
  for (const auto &each : regions_)
    if (const double shown = opacity(each.layer, now); shown > 0)
      if (const auto box = bar(each, offset(each.layer)); box.height > 0)
        result.push_back({box, shown});
  return result;
}

std::optional<ScrollBy> RootModel::wheel(const WheelTurn &turn, double now) {
  const std::scoped_lock lock(mutex_);
  const auto *const found = region(turn.at);
  // With Control it enlarges, as in a browser.
  if (found == nullptr || shown_.sequence == 0 || turn.control ||
      (found->sideways && (turn.shift || std::abs(turn.across) > std::abs(turn.down))))
    return {};
  if (std::exchange(turned_, found->layer) != found->layer)
    turn_ = 0;
  // Whole pixels, or the text would lie between two rows.
  const double distance = turn_ + (turn.down * (turn.lines ? line : 1) * scale_);
  const double whole = std::round(distance);
  turn_ = distance - whole;
  return ScrollBy{.layer = found->layer, .distance = whole, .time = now};
}

bool RootModel::press(const Point &at, double now) {
  const std::scoped_lock lock(mutex_);
  const auto *const found = region(at);
  if (found == nullptr || at.x < found->viewport.x + found->viewport.width - track ||
      opacity(found->layer, now) <= 0)
    return false;
  const auto box = bar(*found, offset(found->layer));
  if (box.height <= 0)
    return false;
  const double into = (at.y - box.y) / box.height;
  held_ = found->layer;
  grip_ = into >= 0 && into <= 1 ? into : 0.5;
  return true;
}

std::optional<ScrollTo> RootModel::drag(const Point &at, double now) const {
  const std::scoped_lock lock(mutex_);
  const auto *const found = region(held_);
  if (found == nullptr)
    return {};
  const double length = bar(*found, 0).height;
  const double travel = found->viewport.height - length - (2 * barInset);
  const double start = at.y - found->viewport.y - barInset - (grip_ * length);
  const double share = travel > 0 ? std::clamp(start / travel, 0.0, 1.0) : 0;
  return ScrollTo{.layer = found->layer, .offset = std::round(share * limit(*found) * scale_), .time = now};
}

bool RootModel::release(double now) {
  const std::scoped_lock lock(mutex_);
  const auto held = std::exchange(held_, 0);
  // Shown for a moment more, as after any scrolling.
  if (held != 0)
    bars_[held] = {offset(held), now};
  return held != 0;
}
} // namespace lc::compositor
