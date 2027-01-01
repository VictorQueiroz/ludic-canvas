#include "inline-host.hpp"
#include <utility>
namespace lc::platform {
InlineHost::InlineHost(Factories kinds, Clock now, std::size_t capacity)
    : factories(kinds.begin(), kinds.end()), clock(std::move(now)), limit(capacity) {}
Id InlineHost::start(unsigned kind) {
  return kind < factories.size() && lane.open(next, factories[kind]) ? next++ : 0;
}
bool InlineHost::post(Id id, Bytes bytes) { return lane.post(id, bytes, limit); }
void InlineHost::drain(const Callback& callback) { lane.drain(callback); }
void InlineHost::stop(Id id) { lane.close(id); }
void InlineHost::turn() { lane.turn(clock()); }
} // namespace lc::platform
