#pragma once

#include <cstddef>
#include <cstdint>
#include <span>

namespace lc::engine {
class Model;
namespace motion { class Channels; }
class Layout;
using Root = std::uint32_t;
struct Handle {
  Root owner;
  std::uint32_t slot;
  std::uint32_t generation;
};
struct Lease {
  void* context{};
  void (*release)(void*) noexcept{};
};

class Engine {
 public:
  Engine() = default;
  ~Engine();
  Engine(const Engine&) = delete;
  Engine& operator=(const Engine&) = delete;

  [[nodiscard]] bool alive(Root root) const noexcept { return find(root) != nullptr; }
  motion::Channels* channels(Root root) noexcept;
  Layout* layout(Root root) noexcept;
  Model* model(Root root) noexcept;
  Root create() noexcept;
  bool destroy(Root root) noexcept;
  Handle insert(Root root, Lease subscription = {}, Lease resource = {}) noexcept;
  [[nodiscard]] bool contains(Root root, Handle handle) const noexcept;
  bool erase(Root root, Handle handle) noexcept;
  bool reserve(Root root, std::uint32_t bytes) noexcept;
  [[nodiscard]] std::span<std::byte> buffer(Root root) const noexcept;
  [[nodiscard]] std::size_t allocations() const noexcept { return live; }

 private:
  struct Scene;
  [[nodiscard]] Scene* find(Root root) const noexcept;
  Scene* scenes{};
  Root issued{};
  std::size_t live{};
  bool closing{};
};
}  // namespace lc::engine
