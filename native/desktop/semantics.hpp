// The semantic nodes of a surface: what its text fields and its accessibility tree are made of.
#pragma once

#include "portable/semantic-tags.hpp"

#include <cstdint>
#include <map>
#include <memory>
#include <span>
#include <string>
#include <variant>
#include <vector>

namespace lc::desktop {
/** One node. Its fields are those of SemanticNode in src/platform/host.ts, by their tag. */
class Node {
public:
  using Field = std::variant<bool, double, std::string>;
  explicit Node(std::uint32_t key) : key_(key) {}
  [[nodiscard]] std::uint32_t key() const { return key_; }
  [[nodiscard]] bool has(std::uint32_t tag) const { return fields_.contains(tag); }
  [[nodiscard]] bool flag(std::uint32_t tag) const;
  [[nodiscard]] double number(std::uint32_t tag, double otherwise = 0) const;
  /** UTF-8, and empty without the field. */
  [[nodiscard]] const std::string &text(std::uint32_t tag) const;
  [[nodiscard]] bool editor() const { return has(tag::editorValue); }
  /** Zero if it is at the top. */
  [[nodiscard]] std::uint32_t parent() const { return static_cast<std::uint32_t>(number(tag::parent)); }
  void set(std::uint32_t tag, Field value) { fields_.insert_or_assign(tag, std::move(value)); }
  void clear(std::uint32_t tag) { fields_.erase(tag); }

private:
  std::uint32_t key_;
  std::map<std::uint32_t, Field> fields_;
};
using Nodes = std::vector<Node>;

/** The nodes after a packet of src/platform/native-semantics.ts. It throws for an invalid one. */
std::shared_ptr<const Nodes> apply(const Nodes &before, std::span<const std::uint8_t> packet);
/** A lone surrogate becomes U+FFFD. */
std::string utf8(std::u16string_view text);
} // namespace lc::desktop
