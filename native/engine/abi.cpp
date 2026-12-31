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
  if (version != LC_ABI || (required & ~(LC_PROBE | LC_MUTATIONS))) return 0;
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
