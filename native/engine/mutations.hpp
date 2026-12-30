#pragma once
#include <cstdint>
#include <span>

namespace lc::engine {
// Reference consumer. Node identifiers belong to one root and never cross threads.
class Model {
 public:
  Model() = default;
  Model(const Model&) = delete;
  Model& operator=(const Model&) = delete;
  ~Model();
  bool apply(std::span<const std::uint8_t> batch) noexcept;
  std::uint32_t child(std::uint32_t parent, unsigned index) const noexcept;
  std::span<const std::uint8_t> field(std::uint32_t id, std::uint32_t key) const noexcept;

 private:
  struct Node;
  Node* nodes{};
  Node* find(std::uint32_t id) const noexcept;
  bool clone(const Model& source) noexcept;
  bool change(std::span<const std::uint8_t> record) noexcept;
};
}  // namespace lc::engine
