#include "display-list.hpp"
#include "tracking.hpp"
#include <iostream>
#include <limits>
#include <memory>
#include <stdexcept>
#include <utility>

using Image = std::shared_ptr<int>;
using List = lc::DisplayList<Image>;
using Commands = std::vector<float>;

static void check(bool ok) {
  if (!ok)
    throw std::runtime_error("Display list contract failed");
}

static void append(Commands &data, int op, float id = 0) {
  size_t at = data.size();
  data.resize(at + 24);
  data[at] = op;
  data[at + 1] = id;
  if (op == 9 || op == 10)
    data[at + 8] = data[at + 11] = data[at + 12] = 1;
}

struct TestRun : lc::TextRun {
  void paint(SkCanvas &, const SkPaint &, const SkPaint &) const override {}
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
    check(forward.marker() == 3 && reverse.marker() == 3);
  }

  // The native word breaker cannot expose intermediate characters of the
  // second word. All seven fit at 42 points, but not at 41.
  auto words = [](double width) {
    const size_t n = width >= 70 ? 7 : 2;
    return std::pair{n * 10., n};
  };
  for (int width : {41, 42, 45}) {
    const auto available = lc::trackingBudget(width, -4, 7, words);
    check(words(available).second == (width < 42 ? 2 : 7));
  }

  // Prefixes can shrink: four wide glyphs followed by fourteen narrow
  // ones contract from 32 points to 18. Adding another wide glyph after
  // that makes the longest fitting break an interior one.
  for (size_t trailing : {0u, 1u, 8u}) {
    std::vector<double> prefix = {0};
    for (size_t i = 0; i < 18 + trailing; ++i)
      prefix.push_back(prefix.back() + (i < 4 || i >= 18 ? 12 : 3));
    auto mixed = [&](double width) {
      const size_t count = std::upper_bound(prefix.begin(), prefix.end(), width) - prefix.begin() - 1;
      return std::pair{prefix[count], count};
    };
    for (double gap : {-11., -4., -3., -0.5, 0., 2.})
      for (int width = 0; width < 200; ++width) {
        size_t expected = 0;
        for (size_t i = 1; i < prefix.size(); ++i)
          if (prefix[i] + gap * i <= width)
            expected = i;
        const auto limit =
            lc::trackingLimit(width, gap, prefix.size() - 1, [&](double w) { return mixed(w).second; });
        // Truncation measures the full tail directly, without a count probe.
        for (auto bound : {limit, prefix.size() - 1}) {
          const auto budget = lc::trackingBudget(width, gap, bound, mixed);
          if (mixed(budget).second != expected)
            throw std::runtime_error("Missed a fitting mixed-width prefix");
        }
      }
  }

  // Exercise the native width solver on every break boundary, both with
  // more clusters fitting the line and with fewer than the untracked run.
  auto measure = [](double width) {
    auto n = std::min<size_t>(16, static_cast<size_t>(width / 10));
    return std::pair{10. * n, n};
  };
  for (int gap : {-9, -3, 0, 2, 14})
    for (int width = 0; width < 400; ++width) {
      const auto limit = lc::trackingLimit(width, gap, 1000000, [&](double w) { return measure(w).second; });
      if (gap < 0)
        check(limit <= 32);
      const auto available = lc::trackingBudget(width, gap, limit, measure);
      check(measure(available).second == std::min<size_t>(16, width / (10 + gap)));
    }
}

static void checkText() {
  List list;
  lc::TextStore runs, other;
  auto run = std::make_shared<TestRun>();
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
  append(first, 8, id);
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
  append(legacy, 8, runs.add(std::make_shared<TestRun>()));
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
    check(list.commands().size() == 4 * 24 && list.commands()[2 * 24 + 13] == 1);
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
    Commands deep;
    for (int i = 1; i <= 6000; i++)
      append(deep, 9, i);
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
