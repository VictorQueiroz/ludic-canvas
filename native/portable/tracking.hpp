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

// A nearly cancelled advance can force one native probe per character.
// Index a shaped paragraph on demand instead. The suffix minima are
// sorted even if the tracked advances themselves change sign; the last
// affordable minimum identifies the rightmost fitting cluster.
class TrackingIndex {
  size_t origin_ = 0;
  std::vector<double> prefix_, minima_;

public:
  void reset(size_t origin, const std::vector<double> &advances, double spacing) {
    origin_ = origin;
    prefix_.resize(advances.size() + 1);
    prefix_[0] = 0;
    double width = 0;
    for (size_t i = 0; i < advances.size(); ++i) {
      width += advances[i];
      prefix_[i + 1] = width + spacing * (i + 1);
    }
    minima_ = prefix_;
    for (size_t i = advances.size(); i; --i)
      minima_[i - 1] = std::min(minima_[i - 1], minima_[i]);
  }
  bool contains(size_t start) const {
    return start >= origin_ && start - origin_ + 1 < prefix_.size();
  }
  size_t fit(size_t start, double width) const {
    const auto offset = start - origin_;
    const auto target = prefix_.at(offset) + width;
    const auto first = minima_.begin() + offset + 1;
    return std::upper_bound(first, minima_.end(), target) - first;
  }
};

// Tracked prefixes need not grow: narrow glyphs can contribute a negative
// advance. Start with all remaining clusters, then discard only impossible
// suffixes. If at most m clusters fit even with n clusters' spacing credit,
// no prefix of length m+1 through n can fit. Ask the native breaker for
// counts only here, without creating glyph runs for speculative layouts.
template <class Count>
size_t trackingLimit(double width, double spacing, size_t remaining, Count clusters) {
  if (spacing < 0) {
    for (int i = 0; i < 4 && remaining; ++i) {
      const auto n = clusters(width - spacing * remaining);
      if (n >= remaining)
        break;
      remaining = n;
    }
  }
  return remaining;
}

// Reserve space for each cluster without changing the native break rules.
// A probe returns the native advance and cluster count for the suggested line.
template <class Measure, class Fit>
double trackingBudget(double width, double spacing, size_t limit, Measure measure, Fit fit) {
  if (!spacing || !limit)
    return width;
  if (spacing < 0) {
    // Truncation probes also include a marker. A shorter word or marker
    // can cost more after tracking; tighten the bound rather than bisecting.
    // After the first unsuccessful measurement, jump to the indexed
    // candidate. Verify with the breaker: word boundaries and contextual
    // shaping can still shorten the line. Never retry without a bound.
    for (int i = 0; i < 8 && limit; ++i) {
      if (i == 1)
        limit = std::min(limit, fit());
      if (!limit)
        break;
      const auto budget = width - spacing * limit;
      const auto [advance, count] = measure(budget);
      if (advance + spacing * count <= width)
        return budget;
      if (!count)
        break;
      limit = std::min(limit, count) - 1;
    }
    return width;
  }
  const auto [advance, count] = measure(width);
  if (advance + spacing * count <= width)
    return width;
  double low = std::max(0., width - spacing * count), high = width;
  // Stop below a subpixel, or once the budget pays exactly for the
  // proposed line and cannot fit another tracked cluster.
  for (int i = 0; i < 48 && high - low > 1e-5; ++i) {
    const auto mid = (low + high) / 2;
    const auto [next, n] = measure(mid);
    if (next + spacing * n > width)
      high = mid;
    else {
      low = mid;
      if (mid >= width - spacing * (n + 1))
        break;
    }
  }
  return low;
}
} // namespace lc
