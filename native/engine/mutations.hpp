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
  [[nodiscard]] std::uint64_t revision() const noexcept { return serial; }
  bool apply(std::span<const std::uint8_t> batch) noexcept;
  [[nodiscard]] std::uint32_t generation(std::uint32_t id) const noexcept;
  [[nodiscard]] std::uint32_t kind(std::uint32_t id) const noexcept;
  [[nodiscard]] std::uint32_t child(std::uint32_t parent, unsigned index) const noexcept;
  [[nodiscard]] std::span<const std::uint8_t> field(std::uint32_t id, std::uint32_t key) const noexcept;

 private:
  struct Node;
  Node* nodes{};
  std::uint64_t serial{};
  std::uint32_t issued{};
  [[nodiscard]] Node* find(std::uint32_t id) const noexcept;
  bool clone(const Model& source) noexcept;
  bool change(std::span<const std::uint8_t> record) noexcept;
};
}  // namespace lc::engine
