// No file descriptors or system clock in the browser reactor. Yoga's
// default logger references stdio even when all configs replace it.
#include <cstdio>

// The linker (--wrap), libc++abi and libc++ look these symbols up by name.
// NOLINTBEGIN(bugprone-reserved-identifier, modernize-avoid-variadic-functions): fixed library ABI.
extern "C" [[noreturn]] void __wrap__ZSt9terminatev() { __builtin_trap(); }
extern "C" [[noreturn]] void __abort_message(const char*, ...) { __builtin_trap(); }
#pragma clang diagnostic ignored "-Wpragma-clang-attribute"
_LIBCPP_BEGIN_NAMESPACE_STD
_LIBCPP_BEGIN_EXPLICIT_ABI_ANNOTATIONS
[[noreturn]] void __libcpp_verbose_abort(const char*, ...) noexcept { __builtin_trap(); }
_LIBCPP_END_EXPLICIT_ABI_ANNOTATIONS
_LIBCPP_END_NAMESPACE_STD
// NOLINTEND(bugprone-reserved-identifier, modernize-avoid-variadic-functions)
