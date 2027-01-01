#pragma once

#include <algorithm>
#include <cmath>

namespace lc::compositor {
struct Rect {
  float left = 0, top = 0, right = 0, bottom = 0;
  bool operator==(const Rect &) const = default;
  [[nodiscard]] bool empty() const { return !(left < right && top < bottom); }
  [[nodiscard]] Rect intersect(const Rect &o) const {
    return {std::max(left, o.left), std::max(top, o.top), std::min(right, o.right), std::min(bottom, o.bottom)};
  }
  [[nodiscard]] Rect join(const Rect &o) const {
    if (empty())
      return o;
    return {std::min(left, o.left), std::min(top, o.top), std::max(right, o.right), std::max(bottom, o.bottom)};
  }
  [[nodiscard]] Rect grow(float by) const { return {left - by, top - by, right + by, bottom + by}; }
  /** The whole pixels it touches. */
  [[nodiscard]] Rect pixels() const {
    return {std::floor(left), std::floor(top), std::ceil(right), std::ceil(bottom)};
  }
};

/** Maps (x, y) to (ax + cy + x0, bx + dy + y0). */
struct Transform {
  float a = 1, b = 0, c = 0, d = 1, x = 0, y = 0;

  /** Applies `inner` first. */
  [[nodiscard]] Transform of(const Transform &inner) const {
    return {(a * inner.a) + (c * inner.b),     (b * inner.a) + (d * inner.b),
            (a * inner.c) + (c * inner.d),     (b * inner.c) + (d * inner.d),
            (a * inner.x) + (c * inner.y) + x, (b * inner.x) + (d * inner.y) + y};
  }
  [[nodiscard]] Rect bounds(const Rect &r) const {
    const float left = (a * r.left) + (c * r.top) + x, top = (b * r.left) + (d * r.top) + y;
    const float wx = a * (r.right - r.left), wy = b * (r.right - r.left);
    const float hx = c * (r.bottom - r.top), hy = d * (r.bottom - r.top);
    return {left + std::min(0.0F, wx) + std::min(0.0F, hx), top + std::min(0.0F, wy) + std::min(0.0F, hy),
            left + std::max(0.0F, wx) + std::max(0.0F, hx), top + std::max(0.0F, wy) + std::max(0.0F, hy)};
  }
  /** The side of a square with the area that one square unit covers. */
  [[nodiscard]] float scale() const { return std::sqrt(std::abs((a * d) - (b * c))); }
  /** True if horizontal and vertical edges stay so. */
  [[nodiscard]] bool upright() const { return (b == 0 && c == 0) || (a == 0 && d == 0); }
};
} // namespace lc::compositor
