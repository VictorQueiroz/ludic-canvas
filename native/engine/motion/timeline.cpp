#include "timeline.hpp"
#include <algorithm>
#include <cmath>

namespace lc::engine::motion {
namespace {
Pose sample(const Track &t, double time) {
  // install() resolves every implicit origin before a track can be sampled.
  const double from = t.from.value_or(t.to);
  if (time < t.start)
    return {from, 0};
  auto velocity = t.velocity ? std::span(&*t.velocity, 1) : std::span<const double>{};
  auto result = sampleVector(t.spec, {&from, 1}, {&t.to, 1}, time, velocity, {}, {}, t.start);
  return {result.value[0], result.velocity[0]};
}
} // namespace

bool Timeline::install(Schedule plan) {
  if (active || !(plan.duration >= 0) || !std::isfinite(plan.duration))
    return false;
  decltype(lanes) next;
  for (auto &t : plan.tracks) {
    if (!t.key.generation || model.generation(t.key.node) != t.key.generation || !std::isfinite(t.start))
      return false;
    if (const auto *frames = std::get_if<KeyframesSpec>(&t.spec.kind))
      for (const auto &frame : frames->frames)
        if (frame.value.size() != 1)
          return false;
    next[t.key].push_back(std::move(t));
  }
  for (auto &[key, list] : next) {
    std::ranges::stable_sort(list, {}, &Track::start);
    const Track *prior = nullptr;
    for (auto &t : list) {
      if (!t.from) {
        if (!prior)
          return false;
        const auto pose = sample(*prior, t.start);
        t.from = pose.value;
        if (!t.velocity && carriesVelocity(t.spec))
          t.velocity = pose.velocity;
      }
      prior = &t;
    }
  }
  labels = std::move(plan.labels);
  lanes = std::move(next);
  duration = plan.duration;
  active = true;
  finished = false;
  time = position = 0;
  direction = 1;
  speed = 1;
  return true;
}

double Timeline::at(double clock) const {
  return playing && !finished
             ? std::clamp(position + std::max(0., clock - anchor) * speed * direction, 0., duration)
             : position;
}

void Timeline::tick(double clock) {
  if (!playing || finished)
    return;
  time = at(clock);
  if (time == (direction > 0 ? duration : 0)) {
    events.push_back({TimelineEvent::finished, sequence, time});
    finished = true;
    position = time;
  }
}

bool Timeline::seek(std::string_view label, unsigned seq, double clock) {
  auto it = labels.find(label);
  return it != labels.end() && apply(Command::seek, seq, clock, it->second);
}

bool Timeline::apply(Command command, unsigned seq, double clock, double value) {
  if (!active || !std::isfinite(clock) || !std::isfinite(value))
    return false;
  auto now = at(clock);
  switch (command) {
  case Command::cancel:
    events.push_back({TimelineEvent::cancelled, seq, now});
    playing = active = false;
    lanes.clear();
    labels.clear();
    return true;
  case Command::play:
    if (direction > 0 && now == duration)
      now = 0;
    if (direction < 0 && now == 0)
      now = duration;
    playing = true;
    finished = false;
    break;
  case Command::pause:
    // A dormant root may observe the terminal instant first on pause.
    tick(clock);
    playing = false;
    break;
  case Command::seek:
    finished = false;
    now = std::clamp(value, 0., duration);
    break;
  case Command::reverse:
    direction = -direction;
    playing = true;
    finished = false;
    break;
  case Command::speed:
    if (!(value > 0))
      return false;
    speed = value;
    break;
  }
  position = time = now;
  anchor = clock;
  sequence = seq;
  return true;
}

std::optional<Pose> Timeline::presented(Channel key) const {
  const auto it = lanes.find(key);
  if (it == lanes.end() || model.generation(key.node) != key.generation)
    return {};
  const auto &tracks = it->second;
  auto next = std::ranges::upper_bound(tracks, time, {}, &Track::start);
  return sample(next == tracks.begin() ? tracks.front() : *std::prev(next), time);
}
} // namespace lc::engine::motion
