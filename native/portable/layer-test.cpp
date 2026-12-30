#include "display-list.hpp"
#include <iostream>
#include <limits>
#include <memory>
#include <stdexcept>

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

int main() {
  try {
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
      ring[11] = 4096 + omitted + (horizontal ? 32 : 12);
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
      ring[11] -= omitted;
      list.submit(2, ring, {}, images);
    }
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
