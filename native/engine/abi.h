#pragma once
#include <stdint.h>

// Only fixed-width values and borrowed byte pointers cross this boundary.
// Native callers stay on the creating thread. Wasm pointers are memory offsets.
#ifdef __cplusplus
extern "C" {
#endif
enum { LC_ABI = 1, LC_PROBE = 1, LC_MUTATIONS = 4, LC_READ = 8, LC_LAYOUT = 16, LC_GEOMETRY = 32, LC_CHANNELS = 64 };
enum { LC_OK, LC_INVALID_ROOT, LC_SHORT_BUFFER, LC_BAD_BATCH };
uint32_t lc_open(uint32_t version, uint32_t required);
uint8_t* lc_reserve(uint32_t root, uint32_t bytes);
const uint8_t* lc_read(uint32_t root, uint32_t count);
uint32_t lc_commit(uint32_t root, uint32_t length);
uint32_t lc_submit(uint32_t root, uint32_t length);
const uint8_t* lc_result(uint32_t root);
const uint8_t* lc_geometry(uint32_t root, float width, float height, float scale, uint32_t force);
uint32_t lc_layout(uint32_t root, float width, float height, float scale);
// 0: rejected, 1: accepted without events, otherwise a borrowed event batch.
uintptr_t lc_motion(uint32_t root, uint32_t count, double clock);
uint32_t lc_close(uint32_t root);
#ifdef __cplusplus
}
#endif
