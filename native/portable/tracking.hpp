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

// Reserve space for each cluster without changing the native break rules.
// A probe returns the native advance and cluster count for the suggested line.
template <class Measure> double trackingBudget(double width, double spacing, size_t limit, Measure measure) {
  if (!spacing || !limit)
    return width;
  const auto [advance, count] = measure(width);
  if (spacing > 0 && advance + spacing * count <= width)
    return width;
  double low = 0, high = width;
  if (spacing < 0) {
    // Negative tracking may admit more clusters. Grow locally rather than
    // processing the whole remaining paragraph for every narrow line.
    const double maximum = width - spacing * limit;
    low = width;
    high = std::min(maximum, width - spacing * (count + 1));
    while (true) {
      const auto [next, n] = measure(high);
      if (next + spacing * n > width)
        break;
      low = high;
      if (high == maximum || high >= width - spacing * (n + 1))
        return low;
      high = std::min(maximum, width + 2 * (high - width));
    }
  } else {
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
