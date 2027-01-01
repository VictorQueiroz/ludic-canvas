#pragma once
#include "text.hpp"
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <unordered_map>
#include <utility>
#include <vector>

namespace lc {

// One complete, immutable presentation per surface. Decode on submission even
// if no drawable is available; presentation never advances the reference base.
// Image is an owning handle (sk_sp<SkImage> in the host).
template <class Image> class DisplayList {
  static constexpr size_t stride = 24;
  static constexpr size_t maxFloats = size_t{64} * 1024 * 1024 / sizeof(float);
  struct Range {
    size_t start, end;
  };
  struct Frame {
    int version = 1;
    std::vector<float> commands;
    std::vector<Image> images;
    RunTable text;
    std::unordered_map<uint32_t, Range> layers;
  };
  Frame current_;

  // Version 2 may carry surface version 1 in the reserved shape tail.
  // Validate before converting a float header or advancing the reuse base.
  static void checkSurface(const float *record) {
    const float *shape = record + (record[0] == 2 ? 14 : 11);
    if (shape[0] == 0)
      return;
    const float w = record[3], h = record[4];
    if (shape[0] < 4096 || shape[0] >= 8192 || std::floor(shape[0]) != shape[0] || w <= 0 || h <= 0 ||
        shape[5] < 0 || shape[6] < 0 || (record[0] == 1 && record[10] <= 0))
      throw std::runtime_error("Invalid surface header");
    const auto flags = static_cast<uint32_t>(shape[0]);
    for (uint32_t i = 0; i < 4; i++) {
      const uint32_t kind = (flags >> (2 * i)) & 3;
      const float limit = kind == 2 ? h : kind == 3 ? w : std::fmin(w, h);
      const float r = shape[i + 1];
      if (r < 0 || r > limit / 2 || (kind == 2 && r > shape[5]) || (kind == 3 && r > shape[6]))
        throw std::runtime_error("Invalid surface radius");
      // An open join extends the stroke perpendicular to the flare.
      if (record[0] == 1 && r > 0 && kind >= 2) {
        const bool horizontal = kind == 2;
        const uint32_t edge = horizontal ? (i & 2 ? 10u : 8u) : (i & 1 ? 9u : 11u);
        if ((flags & (1u << edge)) && shape[horizontal ? 6 : 5] < record[10])
          throw std::runtime_error("Invalid surface join padding");
      }
    }
  }

public:
  [[nodiscard]] int version() const { return current_.version; }
  [[nodiscard]] const auto &commands() const { return current_.commands; }
  [[nodiscard]] const auto &images() const { return current_.images; }
  [[nodiscard]] const auto &text() const { return current_.text; }
  void clear() { current_ = Frame{}; }

  void submit(int version, const std::vector<float> &data, const std::vector<uint32_t> &resources,
              const std::unordered_map<uint32_t, Image> &images, const RunTable &runs = {}) {
    // A refused frame must never become a base for a later reference.
    Frame previous = std::move(current_);
    clear();
    if ((version != 1 && version != 2) || data.size() % stride || data.size() > maxFloats)
      throw std::runtime_error("Invalid drawing protocol or command length");
    Frame next;
    next.version = version;
    next.commands.reserve(data.size());
    std::unordered_map<const void *, size_t> slots;
    std::vector<uint32_t> stack;
    auto append = [&](const float *record, bool retained) {
      if (next.commands.size() > maxFloats - stride)
        throw std::runtime_error("Expanded draw buffer exceeds limit");
      for (size_t field = 0; field < stride; field++)
        if (!std::isfinite(record[field]))
          throw std::runtime_error("Non-finite drawing command");
      const float op = record[0];
      const bool layer = op == 9 || op == 10 || op == 11;
      if (!(op >= 0 && op <= 8 && std::floor(op) == op) && !(layer && version == 2))
        throw std::runtime_error("Unsupported drawing command");
      if (version == 2 && op <= 2)
        checkSurface(record);
      const auto at = next.commands.size();
      next.commands.insert(next.commands.end(), record, record + stride);
      if (op == 9 || op == 10) {
        const auto id = record[1];
        if (id < 1 || id > 0xffffff || std::floor(id) != id || (record[15] != 0 && record[15] != 1))
          throw std::runtime_error("Invalid layer header");
        const auto key = static_cast<uint32_t>(id);
        if (!next.layers.emplace(key, Range{at + stride, 0}).second)
          throw std::runtime_error("Duplicate layer id");
        next.commands[at] = 9;
        stack.push_back(key);
      } else if (op == 11) {
        if (stack.empty())
          throw std::runtime_error("No matching layer open");
        next.layers.at(stack.back()).end = at + stride;
        stack.pop_back();
      } else if (op == 8) {
        const auto id = record[1];
        if (id < 1 || id > 0xffffff || std::floor(id) != id || record[4] <= 0)
          throw std::runtime_error("Invalid native text command");
        const auto &table = retained ? previous.text : runs;
        const auto entry = table.find(static_cast<uint32_t>(id));
        if (entry == table.end() || !entry->second)
          throw std::runtime_error("Unknown native text run in frame");
        const auto format = record[13], fragment = record[14];
        if ((format != 0 || fragment != 0) &&
            (version != 2 || format != 2 || fragment < 1 || fragment > 0xffffff ||
             std::floor(fragment) != fragment || static_cast<size_t>(fragment) > entry->second->fragments.size()))
          throw std::runtime_error("Invalid native text fragment or version");
        const auto [slot, inserted] = next.text.emplace(entry->first, entry->second);
        if (!inserted && slot->second != entry->second)
          throw std::runtime_error("Conflicting native text handles");
      } else if (op == 3 || op == 4) {
        const auto slot = record[13];
        if (slot < 0 || std::floor(slot) != slot ||
            slot >= (retained ? previous.images.size() : resources.size()))
          throw std::runtime_error("Invalid image slot");
        const auto index = static_cast<size_t>(slot);
        Image image;
        if (retained)
          image = previous.images[index];
        else {
          const auto found = images.find(resources[index]);
          if (found == images.end() || !found->second)
            throw std::runtime_error("Unknown renderer resource");
          image = found->second;
        }
        const auto [entry, inserted] = slots.emplace(image.get(), next.images.size());
        if (inserted)
          next.images.push_back(std::move(image));
        next.commands[at + 13] = static_cast<float>(entry->second);
      }
    };
    for (size_t at = 0; at < data.size(); at += stride) {
      append(data.data() + at, false);
      if (data[at] != 10)
        continue;
      const auto found = previous.layers.find(stack.back());
      if (found == previous.layers.end())
        throw std::runtime_error("Unknown retained layer");
      // The old list contains only complete pairs; copying its body through
      // the closing record also indexes all descendants for the next frame.
      for (auto i = found->second.start; i < found->second.end; i += stride)
        append(previous.commands.data() + i, true);
    }
    if (!stack.empty())
      throw std::runtime_error("Unclosed layer");
    current_ = std::move(next);
  }
};
} // namespace lc
