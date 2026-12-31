#pragma once

#include <cstdint>

namespace lc::engine {
// Byte ranges are relative to their owning buffer, never host pointers.
bool valid_range(std::uint32_t capacity, std::uint32_t offset, std::uint32_t length) noexcept;
}  // namespace lc::engine
