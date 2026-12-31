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
  struct Slot {
    size_t number = 0;
    bool rtl = false;
    [[nodiscard]] size_t leading() const { return number - 1 + rtl; }
    [[nodiscard]] size_t trailing() const { return number - rtl; }
  };
  std::vector<Slot> slots_;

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
      if (!slot.number)
        slot = {++next_, rtl};
    }
  }
  [[nodiscard]] size_t offset(size_t cluster) const {
    const auto slot = slots_.at(cluster - origin_);
    if (!slot.number)
      throw std::out_of_range("Missing text cluster");
    return slot.number - 1;
  }

  // Map the insertion point before a logical grapheme to its visual
  // edge. At a bidi boundary Core Text can offer two different edges:
  // preserve its primary choice. Coincident offsets alone cannot tell
  // two adjacent zero-advance graphemes apart, so prefer the next edge.
  [[nodiscard]] size_t caret(size_t cluster, double primary, double secondary) const {
    const auto i = cluster - origin_;
    const auto *before = i && i <= slots_.size() && slots_[i - 1].number ? &slots_[i - 1] : nullptr;
    const auto *after = i < slots_.size() && slots_[i].number ? &slots_[i] : nullptr;
    if (primary == secondary)
      return after ? after->leading() : before ? before->trailing() : 0;
    // A split caret at the start/end of a line has its other edge at
    // the paragraph boundary, outside the embedded directional run.
    const auto left = before ? before->trailing() : after && after->rtl ? 0 : next_;
    const auto right = after ? after->leading() : before && before->rtl ? next_ : 0;
    return primary < secondary ? std::min(left, right) : std::max(left, right);
  }
  size_t marker() { return next_++; }
};

// A nearly cancelled advance can force one native probe per character.
// Index a shaped paragraph on demand instead. The suffix minima are
// sorted even if the tracked advances themselves change sign; the last
// affordable minimum identifies the rightmost fitting cluster.
class TrackingIndex {
  size_t origin_ = 0;
  std::vector<double> prefix_, minima_, breakMinima_;
  std::vector<size_t> ends_;

public:
  void reset(size_t origin, const std::vector<double> &advances, double spacing,
             const std::vector<size_t> &breaks = {}) {
    origin_ = origin;
    prefix_.resize(advances.size() + 1);
    prefix_[0] = 0;
    double width = 0;
    for (size_t i = 0; i < advances.size(); ++i) {
      width += advances[i];
      prefix_[i + 1] = width + spacing * static_cast<double>(i + 1);
    }
    minima_ = prefix_;
    // Prefer legal line breaks over a cheaper cluster in a later word.
    // Keep cluster minima local to each word for forced breaks when
    // even the first word is too wide. No word boundaries for ellipses.
    ends_.clear();
    breakMinima_.clear();
    for (auto end : breaks) {
      if (!end || end > advances.size() || (!ends_.empty() && end <= ends_.back()))
        continue;
      ends_.push_back(end);
      breakMinima_.push_back(prefix_[end]);
    }
    for (size_t i = ends_.size(); i > 1; --i)
      breakMinima_[i - 2] = std::min(breakMinima_[i - 2], breakMinima_[i - 1]);
    size_t begin = 0;
    for (size_t word = 0; word <= ends_.size(); ++word) {
      const auto end = word < ends_.size() ? ends_[word] : advances.size();
      for (size_t i = end; i > begin + 1; --i)
        minima_[i - 1] = std::min(minima_[i - 1], minima_[i]);
      begin = end;
    }
  }
  [[nodiscard]] bool contains(size_t start) const { return start >= origin_ && start - origin_ + 1 < prefix_.size(); }
  [[nodiscard]] size_t fit(size_t start, double width) const {
    const auto offset = start - origin_;
    const auto target = prefix_.at(offset) + width;
    const auto next = std::ranges::upper_bound(ends_, offset);
    const auto firstBreak = breakMinima_.begin() + (next - ends_.begin());
    const auto past = std::upper_bound(firstBreak, breakMinima_.end(), target);
    if (past != firstBreak)
      return ends_[past - breakMinima_.begin() - 1] - offset;
    const auto first = minima_.begin() + static_cast<std::ptrdiff_t>(offset) + 1;
    const auto last = next == ends_.end() ? minima_.end() : minima_.begin() + static_cast<std::ptrdiff_t>(*next) + 1;
    return std::upper_bound(first, last, target) - first;
  }
};

// Tracked prefixes need not grow: narrow glyphs can contribute a negative
// advance. Start with all remaining clusters, then discard only impossible
// suffixes. If at most m clusters fit even with n clusters' spacing credit,
// no prefix of length m+1 through n can fit. Ask the native breaker for
// counts only here, without creating glyph runs for speculative layouts.
template <class Count> size_t trackingLimit(double width, double spacing, size_t remaining, Count clusters) {
  if (spacing < 0) {
    for (int i = 0; i < 4 && remaining; ++i) {
      const auto n = clusters(width - spacing * static_cast<double>(remaining));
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
  if (spacing == 0 || !limit)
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
      const auto budget = width - spacing * static_cast<double>(limit);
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
