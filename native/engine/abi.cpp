#include "layout.hpp"
#include "wire.hpp"
#include <cstring>
#include "mutations.hpp"
#include "abi.h"
#include "scene.hpp"

namespace {
#ifdef __wasm__
#define EXPORT(name) __attribute__((export_name(#name)))
lc::engine::Engine engine;
#else
#define EXPORT(name)
thread_local lc::engine::Engine engine;
#endif
}  // namespace

EXPORT(lc_open) uint32_t lc_open(uint32_t version, uint32_t required) {
  if (version != LC_ABI || (required & ~(LC_PROBE | LC_MUTATIONS | LC_READ | LC_LAYOUT | LC_GEOMETRY))) return 0;
  return engine.create();
}

EXPORT(lc_reserve) uint8_t* lc_reserve(uint32_t root, uint32_t bytes) {
  if (!bytes || !engine.reserve(root, bytes)) return nullptr;
  return reinterpret_cast<uint8_t*>(engine.buffer(root).data());
}

EXPORT(lc_commit) uint32_t lc_commit(uint32_t root, uint32_t length) {
  auto* model = engine.model(root);
  if (!model) return LC_INVALID_ROOT;
  const auto bytes = engine.buffer(root);
  if (length > bytes.size()) return LC_SHORT_BUFFER;
  const auto* data = reinterpret_cast<const uint8_t*>(bytes.data());
  return model->apply({data, length}) ? LC_OK : LC_BAD_BATCH;
}

EXPORT(lc_submit) uint32_t lc_submit(uint32_t root, uint32_t length) {
  // V1 probe: return the first four input bytes in place. No scene changes.
  if (!engine.alive(root)) return LC_INVALID_ROOT;
  if (length != 4 || engine.buffer(root).size() < length) return LC_SHORT_BUFFER;
  return LC_OK;
}

EXPORT(lc_result) const uint8_t* lc_result(uint32_t root) {
  const auto view = engine.buffer(root);
  return view.size() >= 4 ? reinterpret_cast<const uint8_t*>(view.data()) : nullptr;
}

EXPORT(lc_close) uint32_t lc_close(uint32_t root) {
  return engine.destroy(root) ? LC_OK : LC_INVALID_ROOT;
}

// Queries occupy the front of scratch. Grow once, preserving them; output
// follows the last request and never overlaps a later unread key.
EXPORT(lc_read) const uint8_t* lc_read(uint32_t root, uint32_t count) {
  using namespace lc::wire;
  auto* model = engine.model(root);
  if (!model || count > engine.buffer(root).size() / Request::size) return nullptr;
  const auto input = count * Request::size;
  if (input > UINT32_MAX - Batch::size) return nullptr;
  auto bytes = Batch::size;
  auto* requests = reinterpret_cast<uint8_t*>(engine.buffer(root).data());
  for (uint32_t i = 0; i < count; ++i) {
    auto* q = requests + i * Request::size;
    const auto record = model->field(Request::id(q), Request::key(q));
    if (record.size() > UINT32_MAX - input - bytes) return nullptr;
    bytes += static_cast<uint32_t>(record.size());
  }
  if (!engine.reserve(root, input + bytes)) return nullptr;
  requests = reinterpret_cast<uint8_t*>(engine.buffer(root).data());
  auto* out = requests + input;
  auto* next = out + Batch::size;
  uint32_t found = 0;
  for (uint32_t i = 0; i < count; ++i) {
    auto* q = requests + i * Request::size;
    const auto record = model->field(Request::id(q), Request::key(q));
    if (record.empty()) continue;
    std::memcpy(next, record.data(), record.size());
    next += record.size();
    ++found;
  }
  Batch::write(out, version, bytes, found);
  return out;
}

EXPORT(lc_layout) uint32_t lc_layout(uint32_t root, float width, float height, float scale) {
  auto* tree = engine.layout(root);
  if (!tree || !tree->solve(width,height,scale)) return 0;
  return tree->size();
}

EXPORT(lc_geometry) const uint8_t* lc_geometry(uint32_t root, float width, float height, float scale, uint32_t force) {
  auto* tree = engine.layout(root);
  return tree ? tree->geometry(width,height,scale,force != 0) : nullptr;
}
