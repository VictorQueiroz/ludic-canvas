#pragma once
#include <algorithm>
#include <cstddef>
#include <stdexcept>
#include <vector>

namespace lc {
// Runs arrive in visual order, but glyph indices are absolute UTF-16 offsets.
// Assign each touched grapheme a single visual slot, including one only
// partially covered by a run. Adjacent style and fallback runs share it.
class ClusterOrder {
  size_t origin_, next_ = 0;
  std::vector<size_t> slots_;

public:
  explicit ClusterOrder(size_t origin) : origin_(origin) {}
  void visit(const std::vector<size_t> &clusters, size_t start, size_t length, bool rtl) {
    if (!length)
      return;
    const auto first = clusters.at(start) - origin_;
    const auto last = clusters.at(start + length - 1) - origin_;
    if (first > last || last >= clusters.size())
      throw std::out_of_range("Invalid text cluster range");
    if (slots_.size() <= last)
      slots_.resize(last + 1);
    for (size_t i = 0; i <= last - first; ++i) {
      auto &slot = slots_[rtl ? last - i : first + i];
      if (!slot)
        slot = ++next_;
    }
  }
  size_t offset(size_t cluster) const {
    const auto slot = slots_.at(cluster - origin_);
    if (!slot)
      throw std::out_of_range("Missing text cluster");
    return slot - 1;
  }
  size_t marker() { return next_++; }
};

// Bound a negative-spacing probe with cluster breaks, not word breaks.
// An unchanged word boundary says nothing about how many clusters fit
// inside the next word. Grow locally to avoid shaping the whole remaining
// paragraph for each row of a narrow box.
template <class Count>
size_t trackingLimit(double width, double spacing, size_t remaining, Count clusters) {
  if (spacing >= 0 || !remaining)
    return remaining;
  size_t n = std::min<size_t>(remaining, 8);
  while (n < remaining && clusters(width - spacing * n) >= n)
    n = std::min(remaining, 2 * n);
  return n;
}

// Reserve space for each cluster without changing the native break rules.
// A probe returns the native advance and cluster count for the suggested line.
template <class Measure> double trackingBudget(double width, double spacing, size_t limit, Measure measure) {
  if (!spacing || !limit)
    return width;
  double low = 0, high = width;
  if (spacing < 0) {
    low = width;
    high = width - spacing * limit;
    const auto [advance, count] = measure(high);
    if (advance + spacing * count <= width)
      return high;
  } else {
    const auto [advance, count] = measure(width);
    if (advance + spacing * count <= width)
      return width;
    low = std::max(0., width - spacing * count);
  }
  // Stop below a subpixel, or once the budget pays exactly for the
  // proposed line and cannot fit another tracked cluster.
  for (int i = 0; i < 48 && high - low > 1e-5; ++i) {
    const auto mid = (low + high) / 2;
    const auto [next, n] = measure(mid);
    if (next + spacing * n > width)
      high = mid;
    else {
      low = mid;
      if (spacing > 0 && mid >= width - spacing * (n + 1))
        break;
    }
  }
  return low;
}
} // namespace lc
