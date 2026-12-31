#include "mutations.hpp"
#include "wire.hpp"

#include <cstdlib>
#include <cstring>
#include <new>
#include <utility>

namespace lc::engine {
using namespace wire;
using Bytes = std::span<const std::uint8_t>;

namespace {
struct Field {
  Field* next;
  std::uint32_t key;
  std::uint32_t size;
  [[nodiscard]] Bytes bytes() const { return {reinterpret_cast<const std::uint8_t*>(this + 1), size}; }
};

bool validValue(std::uint32_t type, Bytes payload) {
  switch (type) {
    case Value::Clear: return payload.empty();
    case Value::String: return payload.size() % 2 == 0;
    case Value::Boolean: return payload.size() == 1 && payload.front() <= 1;
    case Value::Number:
      // Nonfinite IEEE doubles have an all-ones exponent.
      return payload.size() == 8 && ((payload[7] & 0x7f) != 0x7f || (payload[6] & 0xf0) != 0xf0);
    default: return false;
  }
}
}  // namespace

struct Model::Node {
  Node* next{};
  std::uint32_t id{};
  std::uint32_t kind{};
  std::uint32_t parent{};
  bool attached{};
  Field* fields{};
  std::uint32_t generation{};

  static void release(Node* n) {
    while (auto* field = n->fields) {
      n->fields = field->next;
      std::free(field);
    }
    std::free(n);
  }

  bool set(std::uint32_t key, Bytes bytes) {
    auto** link = &fields;
    while (*link && (*link)->key != key) link = &(*link)->next;
    if (*link) {
      auto* old = *link;
      *link = old->next;
      std::free(old);
    }
    if (bytes.empty()) return true;
    if (bytes.size() > SIZE_MAX - sizeof(Field)) return false;
    auto* storage = std::malloc(sizeof(Field) + bytes.size());
    if (!storage) return false;
    auto* field = new (storage) Field{fields, key, static_cast<std::uint32_t>(bytes.size())};
    std::memcpy(static_cast<void*>(field + 1), bytes.data(), bytes.size());
    fields = field;
    return true;
  }
};

Model::~Model() {
  while (nodes) {
    auto* n = nodes;
    nodes = n->next;
    Node::release(n);
  }
}

Model::Node* Model::find(std::uint32_t id) const noexcept {
  for (auto* n = nodes; n; n = n->next)
    if (n->id == id) return n;
  return nullptr;
}

std::uint32_t Model::generation(std::uint32_t id) const noexcept {
  auto* node = find(id);
  return node ? node->generation : 0;
}

std::uint32_t Model::kind(std::uint32_t id) const noexcept {
  auto* node=find(id);
  return node ? node->kind : 0;
}

std::uint32_t Model::child(std::uint32_t parent, unsigned index) const noexcept {
  for (auto* n = nodes; n; n = n->next)
    if (n->attached && n->parent == parent && !index--) return n->id;
  return 0;
}

Bytes Model::field(std::uint32_t id, std::uint32_t key) const noexcept {
  if (auto* node = find(id))
    for (auto* f = node->fields; f; f = f->next)
      if (f->key == key) return f->bytes();
  return {};
}

bool Model::clone(const Model& source) noexcept {
  auto** tail = &nodes;
  for (auto* n = source.nodes; n; n = n->next) {
    auto* storage = std::malloc(sizeof(Node));
    if (!storage) return false;
    *tail = new (storage) Node{nullptr,n->id,n->kind,n->parent,n->attached};
    (*tail)->generation = n->generation;
    for (auto* f = n->fields; f; f = f->next)
      if (!(*tail)->set(f->key, f->bytes())) return false;
    tail = &(*tail)->next;
  }
  return true;
}

bool Model::apply(Bytes batch) noexcept {
  if (batch.size() < Batch::size || Batch::version(batch.data()) != version ||
      Batch::bytes(batch.data()) != batch.size()) return false;
  auto count = Batch::count(batch.data());
  batch = batch.subspan(Batch::size);
  if (count > batch.size() / Record::size) return false;
  Model staged;
  staged.issued = issued;
  bool dirty = false;
  if (!staged.clone(*this)) return false;
  for (std::uint32_t i = 0; i < count; ++i) {
    if (batch.size() < Record::size) return false;
    const auto size = Record::bytes(batch.data());
    if (size < Record::size || size > batch.size() || !staged.change(batch.first(size))) return false;
    const auto op = Record::kind(batch.data());
    const auto key = Record::key(batch.data());
    // Topology, text and metric fields affect Yoga. Paint-only updates
    // still commit, but must not invalidate the cached layout.
    if (op != Kind::Update || (key >= Style::display && key <= Style::columnGap) ||
        (key >= Style::fontSize && key <= Style::textWrap) || key == Prop::rich ||
        key == State::measuredWidth || key == State::measuredHeight) dirty = true;
    batch = batch.subspan(size);
  }
  if (!batch.empty()) return false;
  std::swap(nodes, staged.nodes);
  issued = staged.issued;
  if (dirty) ++serial;
  return true;
}

bool Model::change(Bytes record) noexcept {
  const auto kind = Record::kind(record.data());
  const auto id = Record::id(record.data());
  const auto key = Record::key(record.data());
  const auto value = Record::value(record.data());
  const auto payload = record.subspan(Record::size);
  if (!id) return false;
  auto* node = find(id);
  if (kind == Kind::Create) {
    if (issued == UINT32_MAX || node || key < Host::view || key > Host::texts || value || !payload.empty()) return false;
    auto* storage = std::malloc(sizeof(Node));
    if (!storage) return false;
    nodes = new (storage) Node{nodes, id, key};
    nodes->generation = ++issued;
    return true;
  }
  if (!node) return false;
  if (kind == Kind::Text)
    return !key && value == Value::String && validValue(value,payload) && node->set(0,record);
  if (kind == Kind::Update)
    return key && validValue(value,payload) && node->set(key,value ? record : Bytes{});
  if (!payload.empty()) return false;
  if (kind == Kind::Resource) return key && node->set(key,value ? record : Bytes{});
  if (kind == Kind::Insert) {
    for (auto ancestor = key; ancestor;) {
      auto* p = find(ancestor);
      if (!p || p == node) return false;
      ancestor = p->parent;
    }
    auto* before = find(value);
    if (value && (!before || before == node || !before->attached || before->parent != key)) return false;
    // A single list stores sibling order; unrelated parents can interleave.
    auto** link = &nodes;
    while (*link != node) link = &(*link)->next;
    *link = node->next;
    link = &nodes;
    while (*link != before) link = &(*link)->next;
    node->next = before;
    *link = node;
    node->parent = key;
    node->attached = true;
    return true;
  }
  if (kind != Kind::Remove || key || value) return false;
  // Iterative pruning also handles deep subtrees without consuming the stack.
  bool removed = false;
  do {
    removed = false;
    auto** link = &nodes;
    while (auto* n = *link) {
      if (n->id == id || (n->parent && !find(n->parent))) {
        *link = n->next;
        Node::release(n);
        removed = true;
      } else link = &n->next;
    }
  } while (removed);
  return true;
}
}  // namespace lc::engine
