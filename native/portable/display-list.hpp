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
  static constexpr size_t maxFloats = 64 * 1024 * 1024 / sizeof(float);
  struct Range {
    size_t start, end;
  };
  struct Frame {
    std::vector<float> commands;
    std::vector<Image> images;
    RunTable text;
    std::unordered_map<uint32_t, Range> layers;
  };
  Frame current_;

public:
  const auto &commands() const { return current_.commands; }
  const auto &images() const { return current_.images; }
  const auto &text() const { return current_.text; }
  void clear() { current_ = Frame{}; }

  void submit(int version, const std::vector<float> &data, const std::vector<uint32_t> &resources,
              const std::unordered_map<uint32_t, Image> &images, const RunTable &runs = {}) {
    // A refused frame must never become a base for a later reference.
    Frame previous = std::move(current_);
    clear();
    if ((version != 1 && version != 2) || data.size() % stride || data.size() > maxFloats)
      throw std::runtime_error("Invalid drawing protocol or command length");
    Frame next;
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
