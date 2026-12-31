#pragma once
#include "channels.hpp"
#include <string>
#include <string_view>

namespace lc::engine::motion {
// Labels, sequences, parallel and stagger are placed by resolveTimeline in TS.
// No second resolver in the compositor. Explicit tracks always own their from;
// implicit keyed transitions inherit the interrupted pose.
struct Track {
  Channel key;
  double start;
  std::optional<double> from;
  double to;
  Spec spec;
  std::optional<double> velocity = std::nullopt;
};
struct Schedule {
  double duration;
  std::map<std::string, double, std::less<>> labels;
  std::vector<Track> tracks;
};
struct TimelineEvent {
  enum Kind { finished, cancelled } kind;
  unsigned sequence;
  double position;
};
class Timeline {
public:
  explicit Timeline(const Model &model) : model(model) {}
  bool install(Schedule);
  enum class Command { play, pause, seek, reverse, speed, cancel };
  bool apply(Command, unsigned sequence, double clock, double value = 0);
  bool seek(std::string_view label, unsigned sequence, double clock);
  void tick(double clock);
  [[nodiscard]] std::optional<Pose> presented(Channel) const;
  std::vector<TimelineEvent> drain() { return std::exchange(events, {}); }

private:
  const Model &model;
  std::map<Channel, std::vector<Track>> lanes;
  std::map<std::string, double, std::less<>> labels;
  std::vector<TimelineEvent> events;
  double duration{}, position{}, anchor{}, time{}, speed = 1;
  int direction = 1;
  unsigned sequence{};
  bool active{}, playing{}, finished{};
  [[nodiscard]] double at(double clock) const;
};
} // namespace lc::engine::motion
