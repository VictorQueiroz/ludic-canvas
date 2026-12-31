#include "motion/channels.hpp"
#include "layout.hpp"
#include "mutations.hpp"
#include "scene.hpp"

#include <cstdlib>
#include <cstring>
#include <new>

namespace lc::engine {
namespace {
struct Node {
  std::uint32_t generation;
  Lease subscription;
  Lease resource;

  void dispose() const noexcept {
    if (subscription.release) subscription.release(subscription.context);
    if (resource.release) resource.release(resource.context);
  }
};
}  // namespace

struct Engine::Scene {
  Root id;
  Scene* next;
  Node* nodes{};
  std::uint32_t capacity{};
  std::uint32_t issued{};
  std::byte* bytes{};
  std::uint32_t size{};
  // Scene is an aggregate: -Wmissing-field-initializers wants this explicit.
  Model model{};  // NOLINT(readability-redundant-member-init): required by the warning above.
  motion::Channels channels{model};
  Layout layout{model};
};

Engine::~Engine() {
  closing = true;
  while (scenes) destroy(scenes->id);
}

Engine::Scene* Engine::find(Root root) const noexcept {
  for (auto* s = scenes; s; s = s->next)
    if (s->id == root) return s;
  return nullptr;
}

motion::Channels* Engine::channels(Root root) noexcept {
  auto* scene = find(root);
  return scene ? &scene->channels : nullptr;
}

Layout* Engine::layout(Root root) noexcept {
  auto* scene=find(root);
  return scene ? &scene->layout : nullptr;
}

Model* Engine::model(Root root) noexcept {
  auto* scene = find(root);
  return scene ? &scene->model : nullptr;
}

Root Engine::create() noexcept {
  if (closing || issued == UINT32_MAX) return 0;
  auto* storage = std::malloc(sizeof(Scene));
  if (!storage) return 0;
  scenes = new (storage) Scene{++issued, scenes};
  ++live;
  return issued;
}

bool Engine::destroy(Root root) noexcept {
  auto** link = &scenes;
  while (*link && (*link)->id != root) link = &(*link)->next;
  if (!*link) return false;
  // Detach before notifying owners: cleanup may reenter and dispose siblings.
  auto* s = *link;
  *link = s->next;
  for (std::uint32_t i = 0; i < s->capacity; ++i)
    if (s->nodes[i].generation) s->nodes[i].dispose();
  live -= 1 + (s->nodes != nullptr) + (s->bytes != nullptr);
  std::free(s->nodes);
  std::free(s->bytes);
  s->~Scene();
  std::free(s);
  return true;
}

Handle Engine::insert(Root root, Lease subscription, Lease resource) noexcept {
  auto* s = find(root);
  if (!s || s->issued == UINT32_MAX) return {};
  std::uint32_t i = 0;
  while (i < s->capacity && s->nodes[i].generation) ++i;
  if (i == s->capacity) {
    if (i > UINT32_MAX / 2 / sizeof(Node)) return {};
    const auto count = i ? i * 2 : 8;
    auto* nodes = static_cast<Node*>(std::realloc(s->nodes, count * sizeof(Node)));
    if (!nodes) return {};
    if (!i) ++live;
    s->nodes = nodes;
    for (auto j = i; j < count; ++j) nodes[j] = {};
    s->capacity = count;
  }
  s->nodes[i] = {++s->issued, subscription, resource};
  return {root, i, s->issued};
}

bool Engine::contains(Root root, Handle h) const noexcept {
  const auto* s = find(root);
  return s && h.owner == root && h.generation && h.slot < s->capacity &&
         s->nodes[h.slot].generation == h.generation;
}

bool Engine::erase(Root root, Handle h) noexcept {
  if (!contains(root, h)) return false;
  auto& slot = find(root)->nodes[h.slot];
  const auto retired = slot;
  slot = {};
  retired.dispose();
  return true;
}

bool Engine::reserve(Root root, std::uint32_t bytes) noexcept {
  auto* s = find(root);
  if (!s) return false;
  if (bytes <= s->size) return true;
  auto* next = static_cast<std::byte*>(std::realloc(s->bytes, bytes));
  if (!next) return false;
  if (!s->size) ++live;
  std::memset(next + s->size, 0, bytes - s->size);
  s->size = bytes;
  s->bytes = next;
  return true;
}

std::span<std::byte> Engine::buffer(Root root) const noexcept {
  const auto* s = find(root);
  if (!s) return {};
  return {s->bytes, s->size};
}
}  // namespace lc::engine
