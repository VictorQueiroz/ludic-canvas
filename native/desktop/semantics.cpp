#include "semantics.hpp"

#include "portable/semantic-delta.hpp"

#include <cmath>
#include <cstring>

namespace lc::desktop {
namespace {
template <class Number> Number read(std::span<const std::uint8_t> bytes) {
  Number number{};
  std::memcpy(&number, bytes.data(), sizeof number);
  return number;
}

Node::Field field(std::uint32_t type, std::span<const std::uint8_t> bytes) {
  if (type == wire::Value::Boolean)
    return bytes.front() != 0;
  if (type == wire::Value::Number) {
    const auto number = read<double>(bytes);
    if (!std::isfinite(number))
      throw std::runtime_error("Invalid semantic number");
    return number;
  }
  // A boolean record can leave the next UTF-16 payload unaligned.
  std::u16string text(bytes.size() / 2, u'\0');
  if (!text.empty())
    std::memcpy(text.data(), bytes.data(), bytes.size());
  return utf8(text);
}
} // namespace

bool Node::flag(std::uint32_t tag) const {
  const auto found = fields_.find(tag);
  const auto *const value = found == fields_.end() ? nullptr : std::get_if<bool>(&found->second);
  return value != nullptr && *value;
}

double Node::number(std::uint32_t tag, double otherwise) const {
  const auto found = fields_.find(tag);
  const auto *const value = found == fields_.end() ? nullptr : std::get_if<double>(&found->second);
  return value == nullptr ? otherwise : *value;
}

const std::string &Node::text(std::uint32_t tag) const {
  static const std::string none;
  const auto found = fields_.find(tag);
  const auto *const value = found == fields_.end() ? nullptr : std::get_if<std::string>(&found->second);
  return value == nullptr ? none : *value;
}

std::shared_ptr<const Nodes> apply(const Nodes &before, std::span<const std::uint8_t> packet) {
  // The nodes before stay as they are, even if the last record is invalid.
  std::map<std::uint32_t, Node> rows;
  std::map<std::uint32_t, std::uint32_t> positions;
  for (const auto &node : before) {
    positions.emplace(node.key(), static_cast<std::uint32_t>(positions.size()));
    rows.emplace(node.key(), node);
  }
  readSemanticDelta(packet, [&](auto kind, auto key, auto tag, auto type, auto payload) {
    using namespace wire;
    if (kind == Kind::SemanticReset) {
      rows.clear();
      positions.clear();
    } else if (kind == Kind::Remove) {
      rows.erase(key);
      positions.erase(key);
    } else if (kind == Kind::Insert) {
      // The tag's place holds the position.
      positions[key] = tag;
      rows.try_emplace(key, key);
    } else {
      const auto found = rows.find(key);
      if (found == rows.end())
        throw std::runtime_error("Unknown semantic node");
      if (type == wire::Value::Clear)
        found->second.clear(tag);
      else
        found->second.set(tag, field(type, payload));
    }
  });
  std::map<std::uint32_t, const Node *> ordered;
  for (const auto &[key, node] : rows)
    if (const auto at = positions.at(key); at >= rows.size() || !node.has(tag::role) || !ordered.emplace(at, &node).second)
      throw std::runtime_error("Invalid semantic order");
  auto result = std::make_shared<Nodes>();
  result->reserve(rows.size());
  for (const auto &[at, node] : ordered)
    result->push_back(*node);
  return result;
}

std::string utf8(std::u16string_view text) {
  std::string result;
  result.reserve(text.size());
  const auto add = [&](std::uint32_t bits) { result.push_back(static_cast<char>(bits)); };
  for (std::size_t i = 0; i < text.size(); i++) {
    std::uint32_t code = text[i];
    if (code >= 0xD800 && code < 0xE000) {
      const std::uint32_t next = i + 1 < text.size() ? text[i + 1] : 0;
      if (code < 0xDC00 && next >= 0xDC00 && next < 0xE000) {
        code = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00);
        i++;
      } else
        code = 0xFFFD;
    }
    if (code < 0x80) {
      add(code);
      continue;
    }
    if (code < 0x800)
      add(0xC0 | (code >> 6));
    else {
      if (code < 0x10000)
        add(0xE0 | (code >> 12));
      else {
        add(0xF0 | (code >> 18));
        add(0x80 | ((code >> 12) & 0x3F));
      }
      add(0x80 | ((code >> 6) & 0x3F));
    }
    add(0x80 | (code & 0x3F));
  }
  return result;
}
} // namespace lc::desktop
