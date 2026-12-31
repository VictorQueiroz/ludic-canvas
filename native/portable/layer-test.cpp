#include "display-list.hpp"
#include "tracking.hpp"
#include <algorithm>
#include <iostream>
#include <limits>
#include <memory>
#include <stdexcept>
#include <utility>

using Image = std::shared_ptr<int>;
using List = lc::DisplayList<Image>;
using Commands = std::vector<float>;
static constexpr size_t stride = 24;

static void check(bool ok) {
  if (!ok)
    throw std::runtime_error("Display list contract failed");
}

static void append(Commands &data, int op, float id = 0) {
  size_t at = data.size();
  data.resize(at + 24);
  data[at] = static_cast<float>(op);
  data[at + 1] = id;
  if (op == 9 || op == 10)
    data[at + 8] = data[at + 11] = data[at + 12] = 1;
}

struct TestRun : lc::TextRun {
  void paint(SkCanvas &, const SkPaint &, const SkPaint &, uint32_t) const override {}
};

static void checkTracking() {
  // Three logical clusters x, a+acute, b split over three visual runs.
  // Both orders must reuse the offset of the shared cluster.
  for (size_t leading : {0u, 7u}) {
    const std::vector<size_t> clusters = {leading, leading + 1, leading + 1, leading + 2};
    lc::ClusterOrder forward(leading);
    forward.visit(clusters, 0, 2, false);
    forward.visit(clusters, 2, 1, false);
    forward.visit(clusters, 3, 1, false);
    lc::ClusterOrder reverse(leading);
    reverse.visit(clusters, 3, 1, true);
    reverse.visit(clusters, 2, 1, true);
    reverse.visit(clusters, 0, 2, true);
    for (auto id : clusters) {
      check(forward.offset(id) == id - leading);
      check(reverse.offset(id) == 2 - (id - leading));
    }
    // Distinct zero-width characters can have identical native offsets.
    // Visual slots still move in opposite directions for RTL and LTR.
    for (size_t i = 0; i <= 3; ++i) {
      check(forward.caret(leading + i, 10, 10) == i);
      check(reverse.caret(leading + i, 10, 10) == 3 - i);
    }
    check(forward.marker() == 3 && reverse.marker() == 3);
  }

  // A | RTL RTL | B: primary and secondary carets can sit on either
  // side of an embedded run. Preserve the native choice at both ends.
  {
    const std::vector<size_t> ids = {5, 6, 7, 8};
    lc::ClusterOrder mixed(5);
    mixed.visit(ids, 0, 1, false);
    mixed.visit(ids, 1, 2, true);
    mixed.visit(ids, 3, 1, false);
    for (auto boundary : {6u, 8u}) {
      check(mixed.caret(boundary, 12, 35) == 1);
      check(mixed.caret(boundary, 35, 12) == 3);
    }
    check(mixed.caret(7, 24, 24) == 2);
    check(mixed.caret(6, 12, 12) == 3);
    check(mixed.caret(8, 12, 12) == 3);

    lc::ClusterOrder trailingRTL(5);
    trailingRTL.visit(ids, 0, 1, false);
    trailingRTL.visit(ids, 1, 2, true);
    check(trailingRTL.caret(8, 35, 12) == 3 && trailingRTL.caret(8, 12, 35) == 1);
    lc::ClusterOrder trailingLTR(5);
    trailingLTR.visit(ids, 1, 2, false);
    trailingLTR.visit(ids, 0, 1, true);
    check(trailingLTR.caret(8, 0, 22) == 0 && trailingLTR.caret(8, 22, 0) == 2);
  }

  // The native word breaker cannot expose intermediate characters of the
  // second word. All seven fit at 42 points, but not at 41.
  auto words = [](double width) {
    const size_t n = width >= 70 ? 7 : 2;
    return std::pair{static_cast<double>(n) * 10., n};
  };
  for (int width : {41, 42, 45}) {
    const auto available = lc::trackingBudget(width, -4, 7, words, [&] { return static_cast<size_t>(width / 6); });
    check(words(available).second == (width < 42 ? 2u : 7u));
  }

  // A fitting cluster inside a later word is not a legal break. Do
  // not walk backwards one word per native probe, or lose earlier fits.
  {
    std::vector<double> advances{3, 3};
    std::vector<size_t> breaks{2};
    for (int i = 0; i < 100; ++i) {
      advances.insert(advances.end(), 10, 10);
      advances.push_back(3);
      breaks.push_back(advances.size());
    }
    advances.insert(advances.end(), 200, 3);
    advances.insert(advances.end(), 2000, 10);
    breaks.push_back(advances.size());
    std::vector<double> widths{0};
    for (double advance : advances)
      widths.push_back(widths.back() + advance);
    size_t probes = 0;
    auto measure = [&](double width) {
      ++probes;
      size_t n = std::ranges::upper_bound(widths, width) - widths.begin() - 1;
      auto it = std::ranges::upper_bound(breaks, n);
      if (it != breaks.begin())
        n = *std::prev(it);
      return std::pair{widths[n], n};
    };
    lc::TrackingIndex index;
    index.reset(0, advances, -9, breaks);
    check(index.fit(2, 20) == 55);
    check(index.fit(2, 2) == 2);
    check(index.fit(2, 0) == 0);
    check(index.fit(2, 400) == 1100);
    const auto limit =
        lc::trackingLimit(20, -9, advances.size(), [&](double w) { return measure(w).second; });
    const auto budget = lc::trackingBudget(20, -9, limit, measure, [&] { return index.fit(0, 20); });
    const auto fit = measure(budget).second;
    if (fit != 90 || probes > 16)
      throw std::runtime_error("Tracked word fit: expected 90, got " + std::to_string(fit));
  }

  // Prefixes can shrink: four wide glyphs followed by fourteen narrow
  // ones contract from 32 points to 18. Adding another wide glyph after
  // that makes the longest fitting break an interior one.
  for (size_t trailing : {0u, 1u, 8u}) {
    std::vector<double> prefix = {0}, advances;
    for (size_t i = 0; i < 18 + trailing; ++i) {
      advances.push_back(i < 4 || i >= 18 ? 12 : 3);
      prefix.push_back(prefix.back() + advances.back());
    }
    auto mixed = [&](double width) {
      const size_t count = std::ranges::upper_bound(prefix, width) - prefix.begin() - 1;
      return std::pair{prefix[count], count};
    };
    for (double gap : {-11., -4., -3., -0.5, 0., 2.})
      for (int width = 0; width < 200; ++width) {
        lc::TrackingIndex index;
        index.reset(17, advances, gap);
        size_t expected = 0;
        for (size_t i = 1; i < prefix.size(); ++i)
          if (prefix[i] + gap * static_cast<double>(i) <= width)
            expected = i;
        check(index.fit(17, width) == expected);
        size_t afterBreak = 0;
        for (size_t i = 3; i < prefix.size(); ++i)
          if (prefix[i] - prefix[2] + gap * static_cast<double>(i - 2) <= width)
            afterBreak = i - 2;
        check(index.fit(19, width) == afterBreak);
        const auto limit =
            lc::trackingLimit(width, gap, prefix.size() - 1, [&](double w) { return mixed(w).second; });
        // Truncation measures the full tail directly, without a count probe.
        for (auto bound : {limit, prefix.size() - 1}) {
          const auto budget =
              lc::trackingBudget(width, gap, bound, mixed, [&] { return index.fit(17, width); });
          if (mixed(budget).second != expected)
            throw std::runtime_error("Missed a fitting mixed-width prefix");
        }
      }
  }

  // Nearly cancelled advances used to discard only one cluster per
  // native call. Check the result as well as a length-independent limit.
  for (size_t length : {10000u, 1000000u}) {
    size_t calls = 0;
    const auto gap = -10. + 10. / static_cast<double>(length);
    auto count = [&](double width) {
      ++calls;
      return std::min(length, static_cast<size_t>(width / 10));
    };
    auto measure = [&](double width) {
      auto n = count(width);
      return std::pair{static_cast<double>(n) * 10., n};
    };
    lc::TrackingIndex index;
    index.reset(0, std::vector<double>(length, 10), gap);
    check(index.contains(length - 1) && !index.contains(length));
    check(index.fit(length - 5, 1) == 5);
    const auto limit = lc::trackingLimit(1, gap, length, count);
    for (auto bound : {limit, length}) {
      const auto budget = lc::trackingBudget(1, gap, bound, measure, [&] { return index.fit(0, 1); });
      check(count(budget) == length / 10);
      if (calls > 32)
        throw std::runtime_error("Too many native tracking probes: " + std::to_string(calls));
    }
  }

  // Exercise the native width solver on every break boundary, both with
  // more clusters fitting the line and with fewer than the untracked run.
  auto measure = [](double width) {
    auto n = std::min<size_t>(16, static_cast<size_t>(width / 10));
    return std::pair{10. * static_cast<double>(n), n};
  };
  for (int gap : {-9, -3, 0, 2, 14})
    for (int width = 0; width < 400; ++width) {
      const auto limit = lc::trackingLimit(width, gap, 1000000, [&](double w) { return measure(w).second; });
      if (gap < 0)
        check(limit <= 32);
      const auto available =
          lc::trackingBudget(width, gap, limit, measure, [&] { return static_cast<size_t>(width / (10 + gap)); });
      check(measure(available).second == std::min<size_t>(16, width / (10 + gap)));
    }
}

static void checkText() {
  List list;
  lc::TextStore runs, other;
  auto run = std::make_shared<TestRun>();
  run->fragments.resize(1);
  run->lines = {{0, 0, 18, {0, 6, 6, 12}}, {3, 18, 18, {12, 6, 0}}};
  check(run->carets() == Commands({0, 6, 6, 12, 6, 0}));
  check(run->range(1, 4) == std::vector<lc::TextRect>{{6, 0, 6, 18}, {6, 18, 6, 18}});
  check(run->range(3, 3) == std::vector<lc::TextRect>{{12, 18, 0, 18}});
  std::weak_ptr<const lc::TextRun> owned = run;
  auto id = runs.add(run);
  check(runs.get(id) == run);
  run.reset();
  Commands first;
  append(first, 9, 1);
  append(first, 8, static_cast<float>(id));
  first[24 + 4] = 2;
  append(first, 11);
  auto reject = [&](const Commands &data, const lc::TextStore &store) {
    try {
      list.submit(2, data, {}, {}, store.runs());
    } catch (const std::runtime_error &) {
      check(list.commands().empty() && list.text().empty());
      return;
    }
    throw std::runtime_error("Invalid text submission accepted");
  };
  reject(first, other);
  for (float invalid : {0.f, 1.25f, 16777216.f}) {
    auto bad = first;
    bad[25] = invalid;
    reject(bad, runs);
  }
  first[24 + 13] = 2;
  first[24 + 14] = 1;
  for (float invalid : {0.f, 1.25f, 2.f}) {
    auto bad = first;
    bad[24 + 14] = invalid;
    reject(bad, runs);
  }
  auto future = first;
  future[24 + 13] = 3;
  reject(future, runs);
  list.submit(2, first, {}, {}, runs.runs());
  runs.release(id);
  check(!owned.expired());
  Commands reuse;
  append(reuse, 10, 1);
  list.submit(2, reuse, {}, {}, runs.runs());
  check(list.text().at(id) == owned.lock());
  reject(first, runs);
  check(owned.expired());
  Commands legacy;
  append(legacy, 8, static_cast<float>(runs.add(std::make_shared<TestRun>())));
  legacy[4] = 1;
  list.submit(1, legacy, {}, {}, runs.runs());
  check(list.text().size() == 1);
  runs.clear();
  list.clear();
  check(list.text().empty());
}

int main() {
  try {
    checkTracking();
    checkText();
    List list;
    std::unordered_map<uint32_t, Image> images{{1, std::make_shared<int>(7)}};
    std::weak_ptr<int> owned = images.at(1);
    Commands first;
    append(first, 9, 1);
    append(first, 9, 2);
    append(first, 3);
    append(first, 11);
    append(first, 11);
    // Submission must establish reuse even if there is no drawable this frame.
    list.submit(2, first, {1}, images);
    images.clear();
    check(!owned.expired());
    Commands second;
    append(second, 10, 1);
    second[2] = 14;
    list.submit(2, second, {}, images);
    check(list.commands().size() == first.size() && list.commands()[2] == 14);
    check(list.images().size() == 1 && *list.images()[0] == 7);
    // A reused child remains addressable and resources are remapped by object, not slot.
    images[1] = std::make_shared<int>(9);
    Commands next;
    append(next, 4);
    append(next, 10, 2);
    list.submit(2, next, {1}, images);
    check(list.commands().size() == 4 * stride && list.commands()[2 * stride + 13] == 1);
    check(list.images().size() == 2 && *list.images()[0] == 9 && *list.images()[1] == 7);
    auto reject = [&](int version, const Commands &data) {
      bool failed = false;
      try {
        list.submit(version, data, {}, images);
      } catch (const std::runtime_error &) {
        failed = true;
      }
      check(failed && list.commands().empty() && list.images().empty());
    };
    reject(2, second);
    check(owned.expired());
    for (int version : {0, 1, 3})
      reject(version, first);
    Commands reuse;
    append(reuse, 10, 2);
    list.submit(2, first, {1}, images);
    list.clear();
    reject(2, reuse);
    list.submit(2, first, {1}, images);
    list.submit(1, {}, {}, images);
    reject(2, reuse);
    for (int op : {8, 9, 10, 11, 12}) {
      Commands bad;
      append(bad, op, 1);
      reject(2, bad);
    }
    for (float id : {0.f, -1.f, 1.5f, 16777216.f}) {
      Commands bad;
      append(bad, 9, id);
      append(bad, 11);
      reject(2, bad);
    }
    list.submit(2, first, {1}, images);
    Commands duplicate = second;
    append(duplicate, 10, 2);
    reject(2, duplicate);
    reject(2, reuse);
    Commands bad(1, 0);
    reject(2, bad);
    bad.resize(24);
    bad[0] = 3;
    reject(1, bad);
    bad[0] = 0;
    bad[13] = std::numeric_limits<float>::infinity();
    reject(2, bad);
    Commands treated(24);
    treated[3] = treated[4] = 16;
    treated[11] = 4098;
    treated[12] = treated[16] = 8;
    list.submit(2, treated, {}, images);
    check(list.commands() == treated);
    for (float flags : {1.f, 4096.5f, 8192.f, 1e30f}) {
      auto invalid = treated;
      invalid[11] = flags;
      reject(2, invalid);
      list.submit(1, invalid, {}, images); // V1 never interprets padding.
      check(list.version() == 1);
    }
    for (float radius : {-1.f, 9.f}) {
      auto invalid = treated;
      invalid[12] = radius;
      reject(2, invalid);
    }
    treated[16] = 7;
    reject(2, treated);
    // Open bottom and right joins require the full stroke in the other axis.
    for (bool horizontal : {true, false}) {
      Commands ring(24);
      ring[0] = 1;
      ring[3] = ring[4] = 16;
      ring[10] = 2;
      const int omitted = horizontal ? 1024 : 512;
      ring[11] = static_cast<float>(4096 + omitted + (horizontal ? 32 : 12));
      ring[horizontal ? 14 : 13] = 6;
      ring[horizontal ? 16 : 17] = 6;
      const int join = horizontal ? 17 : 16;
      ring[join] = 2;
      list.submit(2, ring, {}, images);
      for (float pad : {0.f, 1.875f}) {
        ring[join] = pad;
        reject(2, ring);
        list.submit(1, ring, {}, images);
      }
      ring[join] = 0;
      ring[11] -= static_cast<float>(omitted);
      list.submit(2, ring, {}, images);
    }
    Commands deep;
    for (int i = 1; i <= 6000; i++)
      append(deep, 9, static_cast<float>(i));
    for (int i = 1; i <= 6000; i++)
      append(deep, 11);
    list.submit(2, deep, {}, images);
    list.submit(2, second, {}, images);
    check(list.commands().size() == deep.size());
    std::cout
        << "Retained display list: negotiation, nested reuse, resource ownership and rejection passed.\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
