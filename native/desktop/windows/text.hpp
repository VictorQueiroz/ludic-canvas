// Text between the application, which has UTF-8, and Windows, which has UTF-16.
#pragma once

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <bit>
#include <concepts>
#include <string>
#include <string_view>

namespace lc::desktop {
/** A pointer or handle that Windows passes as a number. */
template <typename T> T from(std::integral auto value) { return std::bit_cast<T>(value); }

inline std::wstring wide(std::string_view text) {
  const auto size = static_cast<int>(text.size());
  std::wstring result(static_cast<std::size_t>(MultiByteToWideChar(CP_UTF8, 0, text.data(), size, nullptr, 0)), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), size, result.data(), static_cast<int>(result.size()));
  return result;
}
inline std::string narrow(std::wstring_view text) {
  const auto size = static_cast<int>(text.size());
  std::string result(
      static_cast<std::size_t>(WideCharToMultiByte(CP_UTF8, 0, text.data(), size, nullptr, 0, nullptr, nullptr)), '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.data(), size, result.data(), static_cast<int>(result.size()), nullptr, nullptr);
  return result;
}
} // namespace lc::desktop
