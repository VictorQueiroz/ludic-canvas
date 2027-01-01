#pragma once

#include <cstdio>
#include <source_location>

namespace lc::test {
inline int failures = 0;

/** Reports a broken expectation and carries on, so one run shows all of them. */
inline void expect(bool holds, const std::source_location &at = std::source_location::current()) {
  if (holds)
    return;
  failures++;
  std::fprintf(stderr, "%s:%u: expectation failed in %s\n", at.file_name(), at.line(), at.function_name());
}
} // namespace lc::test
