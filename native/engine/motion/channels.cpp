#include "channels.hpp"
#include <algorithm>
#include <cmath>

namespace lc::engine::motion {
void Channels::end(State &state, Event::Phase phase) {
  auto &change = state.change;
  if (!change.spec)
    return;
  events.push_back({phase, change.handle, change.id, state.pose});
  change.spec.reset();
}

void Channels::advance(State &state, double time) {
  const auto &change = state.change;
  if (!change.spec)
    return;
  if (reduced && change.instantWhenReduced) {
    state.pose = {change.target, 0};
    end(state, Event::completed);
    return;
  }
  const auto velocity = change.velocity ? std::span(&*change.velocity, 1) : std::span<const double>{};
  const auto result = sampleVector(*change.spec, {&change.from, 1}, {&change.target, 1},
                                   std::max(state.start, time), velocity, {}, {}, state.start);
  state.pose = {result.value.front(), result.velocity.front()};
  if (result.settled)
    end(state, Event::completed);
}

void Channels::sample(double time) {
  for (auto it = channels.begin(); it != channels.end();) {
    auto &state = it->second;
    if (!live(it->first)) {
      end(state, Event::interrupted);
      it = channels.erase(it);
    } else {
      advance(state, time);
      ++it;
    }
  }
}

void Channels::reduce(bool enabled, double time) {
  sample(time);
  reduced = enabled;
  if (enabled)
    sample(time);
}

bool Channels::commit(std::span<const Change> changes, double time) {
  if (!std::isfinite(time))
    return false;
  for (const auto &c : changes) {
    if (!live(c.channel) || !std::isfinite(c.from) || !std::isfinite(c.target) ||
        (c.velocity && !std::isfinite(*c.velocity)))
      return false;
    if (!c.spec)
      continue;
    if (!c.id || !c.handle)
      return false;
    if (const auto *frames = std::get_if<KeyframesSpec>(&c.spec->kind)) {
      for (const auto &frame : frames->frames)
        if (frame.value.size() != 1 || !std::isfinite(frame.value[0]) ||
            !(frame.offset >= 0 && frame.offset <= 1))
          return false;
    }
  }
  sample(time);
  for (auto change : changes) {
    const auto key = change.channel;
    const auto found = channels.find(key);
    if (found != channels.end()) {
      auto &old = found->second;
      change.from = old.pose.value;
      if (old.change.spec && change.spec && carriesVelocity(*change.spec) && !change.velocity)
        change.velocity = old.pose.velocity;
      end(old, Event::interrupted);
    }
    auto &state = channels.insert_or_assign(key, State{change, {change.target, 0}, time}).first->second;
    if (!change.spec)
      continue;
    state.pose = {change.from, change.velocity.value_or(0)};
    events.push_back({Event::started, change.handle, change.id, state.pose});
    advance(state, time);
  }
  return true;
}

bool Channels::cancel(Channel key, double time) {
  sample(time);
  auto it = channels.find(key);
  if (it == channels.end() || !it->second.change.spec)
    return false;
  end(it->second, Event::interrupted);
  it->second.pose.velocity = 0;
  return true;
}

std::optional<Pose> Channels::read(Channel key) const {
  const auto it = channels.find(key);
  if (!live(key) || it == channels.end())
    return {};
  return it->second.pose;
}

// A source can also be a compositor-owned scroll offset and its velocity.
Pose Channels::derive(Pose source, const Expression &expression) {
  const auto [value, slope] = evaluate(expression, source.value);
  return {value, source.velocity * slope};
}
} // namespace lc::engine::motion
