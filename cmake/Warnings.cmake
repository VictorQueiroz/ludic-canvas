# The one warning policy for first-party C++ and Objective-C++. Dependencies
# never call this: they stay behind SYSTEM include directories or -w.
include_guard(GLOBAL)

set(LC_STRICT_WARNINGS -Wall -Wextra -pedantic -Werror)

function(lc_strict_warnings)
  foreach(target IN LISTS ARGN)
    # Objective-C's nil-coalescing `a ?: b` is a GNU extension to -pedantic.
    target_compile_options(${target} PRIVATE ${LC_STRICT_WARNINGS}
      $<$<COMPILE_LANGUAGE:OBJCXX>:-Wno-gnu-conditional-omitted-operand>)
  endforeach()
endfunction()
