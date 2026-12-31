#include "range.hpp"

namespace lc::engine {
bool valid_range(std::uint32_t capacity, std::uint32_t offset, std::uint32_t length) noexcept {
  return offset <= capacity && length <= capacity - offset;
}
}  // namespace lc::engine
