#pragma once
#include "mutations.hpp"
#include <yoga/Yoga.h>

namespace lc::engine {
class Layout {
 public:
  // A root-owned native metrics service, not an imported JavaScript callback.
  using Measure = YGSize (*)(void*, std::uint32_t, float, YGMeasureMode, float, YGMeasureMode) noexcept;
  explicit Layout(const Model& source) : model(source) {}
  Layout(const Layout&) = delete;
  Layout& operator=(const Layout&) = delete;
  ~Layout();
  bool solve(float width, float height, float scale, Measure measure = nullptr,
             void* context = nullptr) noexcept;
  [[nodiscard]] YGNodeConstRef node(std::uint32_t id) const noexcept;
  const std::uint8_t* geometry(float width, float height, float scale, bool force) noexcept;
  [[nodiscard]] unsigned size() const noexcept { return count; }

 private:
  struct Entry;
  struct Row;
  Row* previous{};
  unsigned previousCount{};
  std::uint8_t* output{};
  std::uint64_t delivered{};
  unsigned passes{};
  unsigned lastPass{};
  float lastWidth{}, lastHeight{}, lastScale{};
  const Model& model;
  std::uint64_t revision{};
  YGNodeRef viewport{};
  Entry* entries{};
  YGConfigRef config{};
  unsigned count{};
  void clear() noexcept;
};
}  // namespace lc::engine
