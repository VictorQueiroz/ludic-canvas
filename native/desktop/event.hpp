// What a window tells its application: one flat object, as PlatformEvent in src/platform/host.ts.
#pragma once

#include <cstdint>
#include <string>
#include <utility>
#include <variant>
#include <vector>

namespace lc::desktop {
/** Text is UTF-8. */
using Value = std::variant<std::nullptr_t, bool, double, std::string>;
using Event = std::vector<std::pair<const char *, Value>>;
/** A node's key, or null for zero. */
inline Value nodeKey(std::uint32_t key) { return key == 0 ? Value(nullptr) : Value(static_cast<double>(key)); }

/** Each of these goes to an application as `shiftKey` and so on. */
struct Modifiers {
  bool shift = false, control = false, alt = false, meta = false;
};
} // namespace lc::desktop
