#pragma once
#include "../compositor/frame.hpp"
#include "text.hpp"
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
  using Reader = FrameReader<Image, RunPtr>;
  typename Reader::Picture current_;

public:
  [[nodiscard]] int version() const { return current_.version; }
  [[nodiscard]] const auto &commands() const { return current_.commands; }
  [[nodiscard]] const auto &images() const { return current_.images; }
  [[nodiscard]] const auto &text() const { return current_.text; }
  void clear() { current_ = {}; }

  void submit(int version, const std::vector<float> &data, const std::vector<uint32_t> &resources,
              const std::unordered_map<uint32_t, Image> &images, const RunTable &runs = {}) {
    typename Reader::Picture next;
    const auto refusal = Reader::read(current_, version, data, resources, images, runs, next);
    if (refusal != Refusal::none) {
      // A refused frame must never become a base for a later reference.
      clear();
      throw std::runtime_error(describe(refusal));
    }
    current_ = std::move(next);
  }
};
} // namespace lc
