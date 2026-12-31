#include "abi.h"
#include "range.hpp"

#if defined(__wasm_atomics__)
#error "The reference engine contract must use unshared memory"
#endif

int lifecycle();
int mutation_contract();
int layout_contract();
int motion_contract();
int channel_contract();
int timeline_contract();

namespace {
int contract() {
  using lc::engine::valid_range;
  if (!valid_range(0, 0, 0)) return 1;
  if (!valid_range(32, 8, 24)) return 2;
  if (valid_range(32, 33, 0)) return 3;
  if (valid_range(32, 8, 25)) return 4;
  if (valid_range(UINT32_MAX, UINT32_MAX - 1, 3)) return 5;
  if (lc_open(2, LC_PROBE) || lc_open(LC_ABI, 2)) return 17;
  const auto a = lc_open(LC_ABI, LC_PROBE);
  const auto b = lc_open(LC_ABI, 0);
  if (!a || !b || !lc_reserve(a, 3) || lc_submit(a, 4) != LC_SHORT_BUFFER) return 18;
  auto* input = lc_reserve(a, 4);
  if (!input) return 19;
  input[0] = 42;
  if (lc_submit(a, 4) || !lc_reserve(b, 1024 * 1024) || lc_result(a)[0] != 42) return 20;
  if (lc_close(b) || lc_submit(b, 4) != LC_INVALID_ROOT || lc_result(b) || lc_close(a)) return 21;
  if (const int error = mutation_contract()) return error;
  if (const int error = layout_contract()) return error;
  if (const int error = motion_contract()) return error;
  if (const int error = channel_contract()) return error;
  if (const int error = timeline_contract()) return error;
  return lifecycle();
}
}  // namespace

#ifdef __wasm__
extern "C" __attribute__((export_name("contract"))) int run_contract() { return contract(); }
#else
int main() { return contract(); }
#endif
