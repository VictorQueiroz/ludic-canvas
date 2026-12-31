#include "../wire.hpp"
#pragma once
#include "../mutations.hpp"
#include "derived.hpp"
#include "sample.hpp"
#include <compare>
#include <map>
#include <utility>

namespace lc::engine::motion {
struct Channel {
  std::uint32_t node, generation, property;
  auto operator<=>(const Channel &) const = default;
};
struct Pose {
  double value, velocity;
};
struct Event {
  enum Phase {
    started = wire::Phase::started,
    interrupted = wire::Phase::interrupted,
    completed = wire::Phase::completed
  } phase;
  std::uint32_t handle, id;
  Pose pose;
};
struct Change {
  Channel channel;
  std::uint32_t handle, id;
  double from, target;
  std::optional<Spec> spec = std::nullopt;
  std::optional<double> velocity = std::nullopt;
  bool instantWhenReduced{};
};

// Each scene owns a timeline. A handle may outlive multiple sequential changes.
// No callback while applying a commit: nested writes form the next transaction.
class Channels {
public:
  explicit Channels(const Model &model) : model(model) {}
  bool commit(std::span<const Change> changes, double time);
  bool cancel(Channel key, double time);
  void sample(double time);
  void reduce(bool enabled, double time);
  [[nodiscard]] std::optional<Pose> read(Channel) const;
  static Pose derive(Pose, const Expression &);
  [[nodiscard]] std::size_t size() const { return channels.size(); }
  std::vector<Event> drain() { return std::exchange(events, {}); }

private:
  struct State {
    Change change;
    Pose pose;
    double start;
  };
  const Model &model;
  std::map<Channel, State> channels;
  std::vector<Event> events;
  bool reduced{};
  void end(State &, Event::Phase);
  void advance(State &, double);
  [[nodiscard]] bool live(Channel c) const { return c.generation && model.generation(c.node) == c.generation; }
};
} // namespace lc::engine::motion
