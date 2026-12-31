#include "scene.hpp"

int lifecycle() {
  using namespace lc::engine;
  unsigned released = 0;
  Engine engine;
  const auto baseline = engine.allocations();
  const Root survivor = engine.create();
  const auto keep = engine.insert(survivor);
  if (!engine.reserve(survivor, 1)) return 6;
  engine.buffer(survivor)[0] = std::byte{42};
  Handle stale{};
  for (int cycle = 0; cycle < 512; ++cycle) {
    const Root id = engine.create();
    if (!id || id == stale.owner || engine.destroy(stale.owner)) return 7;
    released = 0;
    Lease lease{&released, [](void* ctx) noexcept { ++*static_cast<unsigned*>(ctx); }};
    auto first = engine.insert(id, lease, lease);
    if (engine.erase(id, stale) || engine.erase(id, keep) || engine.erase(survivor, first)) return 8;
    if (!engine.erase(id, first) || released != 2) return 9;
    stale = engine.insert(id, lease, lease);
    if (first.slot != stale.slot || engine.erase(id, first) || released != 2) return 10;
    for (int i = 0; i < 32; ++i)
      if (!engine.insert(id).generation) return 11;
    if (!engine.contains(id, stale) || !engine.reserve(id, cycle + 1)) return 12;
    engine.buffer(id)[0] = std::byte{99};
    if (!engine.destroy(id) || engine.destroy(id) || released != 4) return 13;
    if (!engine.contains(survivor, keep) || engine.buffer(survivor)[0] != std::byte{42}) return 14;
    if (engine.allocations() != baseline + 3) return 15;
  }
  if (!engine.destroy(survivor) || engine.allocations() != baseline) return 16;
  return 0;
}
