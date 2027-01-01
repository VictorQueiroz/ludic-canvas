#pragma once

#include "frame.hpp"

#include <algorithm>
#include <cstdio>
#include <initializer_list>
#include <source_location>
#include <vector>

namespace lc::test {
inline int failures = 0;

/** Reports a broken expectation and carries on, so one run shows all of them. */
inline void expect(bool holds, const std::source_location &at = std::source_location::current()) {
  if (holds)
    return;
  failures++;
  std::fprintf(stderr, "%s:%u: expectation failed in %s\n", at.file_name(), at.line(), at.function_name());
}

/** Writes the records of a retained layer frame. */
struct Writer {
  std::vector<float> data;
  Writer &write(DrawOp op, std::initializer_list<float> fields = {}) {
    const auto at = data.size();
    data.resize(at + commandStride);
    data[at] = static_cast<float>(op);
    std::ranges::copy(fields, data.begin() + static_cast<std::ptrdiff_t>(at) + 1);
    return *this;
  }
  Writer &open(float id, float x = 0, DrawOp op = DrawOp::layerOpen) {
    return write(op, {id, x, 0, 10, 10, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0});
  }
  Writer &reuse(float id, float x = 0) { return open(id, x, DrawOp::layerReuse); }
  Writer &close() { return write(DrawOp::layerClose); }
  Writer &rect(float x) { return write(DrawOp::rect, {x, 0, 1, 1, 1, 1, 1, 1}); }
  Writer &image(float slot) { return write(DrawOp::image, {0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, slot}); }
};
} // namespace lc::test
