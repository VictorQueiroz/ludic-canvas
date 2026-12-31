#include "range.hpp"

#if defined(__wasm_atomics__)
#error "The reference engine contract must use unshared memory"
#endif

namespace {
int contract() {
  using lc::engine::valid_range;
  if (!valid_range(0, 0, 0)) return 1;
  if (!valid_range(32, 8, 24)) return 2;
  if (valid_range(32, 33, 0)) return 3;
  if (valid_range(32, 8, 25)) return 4;
  if (valid_range(UINT32_MAX, UINT32_MAX - 1, 3)) return 5;
  return 0;
}
}  // namespace

#ifdef __wasm__
extern "C" __attribute__((export_name("contract"))) int run_contract() { return contract(); }
#else
int main() { return contract(); }
#endif
