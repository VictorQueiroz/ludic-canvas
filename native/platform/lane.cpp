#include "lane.hpp"
#include <algorithm>
#include <utility>
namespace lc::platform {
namespace {
class Sender final : public Outbox {
  Batch& batch;
  Id id;

public:
  Sender(Batch& answers, Id source) : batch(answers), id(source) {}
  void send(Bytes bytes) override { batch.push_back({id, {bytes.begin(), bytes.end()}}); }
};
} // namespace
bool Lane::open(Id id, Factory factory) {
  if (!id || !factory || live.contains(id))
    return false;
  auto service = factory();
  return service && live.emplace(id, Entry{std::move(service)}).second;
}
bool Lane::close(Id id) {
  if (!live.erase(id))
    return false;
  auto stopped = [id](const Message& m) { return m.id == id; };
  std::erase_if(input, stopped);
  std::erase_if(output, stopped);
  return true;
}
bool Lane::post(Id id, Bytes bytes, std::size_t limit) {
  auto it = live.find(id);
  if (it == live.end())
    return false;
  auto& waiting = it->second.waiting;
  auto cost = std::max<std::size_t>(1, bytes.size());
  if (waiting > limit || cost > limit - waiting)
    return false;
  waiting += cost;
  input.push_back({id, {bytes.begin(), bytes.end()}});
  return true;
}
std::optional<Time> Lane::due() const {
  std::optional<Time> first;
  for (const auto& [id, entry] : live) {
    auto time = entry.service->due();
    if (time && (!first || time < first))
      first = time;
  }
  return first;
}
void Lane::turn(Time now) {
  turn(now, input, {});
  input.clear();
}
void Lane::turn(Time now, const Batch& messages, const std::function<bool(Id, std::size_t)>& active) {
  // A queued cancellation wins over a wake on this turn.
  for (const auto& [id, bytes] : messages) {
    auto it = live.find(id);
    if (it == live.end() || (active && !active(id, std::max<std::size_t>(1, bytes.size()))))
      continue;
    auto& entry = it->second;
    entry.waiting = 0;
    Sender sender(output, id);
    entry.service->receive(bytes, now, sender);
  }
  for (auto& [id, entry] : live) {
    if (auto time = entry.service->due(); time && *time <= now) {
      if (active && !active(id, 0))
        continue;
      Sender sender(output, id);
      entry.service->wake(now, sender);
    }
  }
}
Batch Lane::take() { return std::exchange(output, {}); }
void Lane::drain(const Callback& callback) {
  for (const auto& [id, bytes] : take())
    if (live.contains(id))
      callback(id, bytes);
}
} // namespace lc::platform
