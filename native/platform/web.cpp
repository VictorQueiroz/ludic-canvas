#include "lane.hpp"
#include "plan.hpp"
#include "services/relay.hpp"
#include <cmath>
#include <cstring>

namespace {
using namespace lc::platform;
Lane lane;
Id next = 1;
std::vector<unsigned> scratch;
unsigned reserved = 0;
std::vector<std::byte> results;
bool valid(double value, double max = 4294967295.0) {
  return value >= 0 && value <= max && value == std::trunc(value);
}
bool timeValid(double value) { return valid(value, 9007199254740991.0); }
} // namespace
#define EXPORT(name) extern "C" __attribute__((export_name("lc_lane_" #name)))
EXPORT(version) unsigned version() { return 1; }
EXPORT(plan) double policy(double hardware, double threads, double mode, double count) {
  if (!valid(hardware) || !valid(threads, 1) || !valid(mode, 2) || !valid(count))
    return -1;
  return plan(static_cast<unsigned>(hardware), threads == 1, static_cast<Mode>(static_cast<unsigned>(mode)),
              static_cast<unsigned>(count));
}
EXPORT(open) double openLane(double kind) {
  if (kind != 0 || !lane.open(next, relay))
    return 0;
  return next++;
}
EXPORT(reserve) unsigned* reserve(double bytes) {
  if (!valid(bytes, defaultLimit))
    return nullptr;
  reserved = static_cast<unsigned>(bytes);
  scratch.resize(std::max(1U, (reserved + 3) / 4));
  return scratch.data();
}
EXPORT(place) int placement(double count) {
  if (!valid(count, reserved / 4.0) || count == 0)
    return -1;
  return static_cast<int>(place({scratch.data(), static_cast<unsigned>(count)}));
}
EXPORT(post) bool post(double id, double bytes, double now) {
  if (!valid(id) || !valid(bytes, reserved) || !timeValid(now) || scratch.empty())
    return false;
  return lane.post(static_cast<Id>(id),
                   std::as_bytes(std::span(scratch)).first(static_cast<unsigned>(bytes)));
}
EXPORT(due) double due() { return static_cast<double>(lane.due().value_or(-1)); }
EXPORT(turn) bool turn(double now) {
  if (!timeValid(now))
    return false;
  lane.turn(static_cast<Time>(now));
  return true;
}
EXPORT(drain) unsigned drain() {
  results.clear();
  for (const auto& [id, bytes] : lane.take()) {
    const unsigned header[] = {id, static_cast<unsigned>(bytes.size())};
    const auto offset = results.size();
    results.resize(offset + 8 + ((bytes.size() + 3) & ~3U));
    std::memcpy(results.data() + offset, header, 8);
    if (!bytes.empty())
      std::memcpy(results.data() + offset + 8, bytes.data(), bytes.size());
  }
  return results.size();
}
EXPORT(results) const std::byte* data() { return results.data(); }
EXPORT(close) bool closeLane(double id) { return valid(id) && lane.close(static_cast<Id>(id)); }
