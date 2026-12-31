cmake_minimum_required(VERSION 3.28)
project(LudicEngine LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(CheckCXXSourceCompiles)
check_cxx_source_compiles("
#include <span>
#include <cstdint>
constexpr unsigned mode() {
  if consteval { return 23; } else { return 0; }
}
static_assert(mode() == 23 && sizeof(std::uint32_t) == 4);
int main() { return std::span<int>{}.size(); }
" LC_ENGINE_HAS_CXX23)
if(NOT LC_ENGINE_HAS_CXX23)
  message(FATAL_ERROR "Engine requires C++23 if consteval, std::span and 32-bit uint32_t. See CMakeConfigureLog.yaml.")
endif()

add_library(lc_engine STATIC range.cpp scene.cpp abi.cpp mutations.cpp)
target_include_directories(lc_engine PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")
add_executable(engine-contract contract.cpp lifecycle.cpp mutation-contract.cpp)
target_link_libraries(engine-contract PRIVATE lc_engine)

enable_testing()
if(CMAKE_SYSTEM_NAME STREQUAL "WASI")
  set_target_properties(engine-contract PROPERTIES SUFFIX ".wasm")
  if(NOT CMAKE_CXX_COMPILER_TARGET STREQUAL "wasm32-wasip1")
    message(FATAL_ERROR "Use the single-thread wasm32-wasip1 toolchain")
  endif()
  target_link_options(engine-contract PRIVATE -mexec-model=reactor -Wl,--strip-all)
  find_program(NODE node REQUIRED)
  add_test(NAME engine-contract COMMAND "${NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/run.ts" "$<TARGET_FILE:engine-contract>")
elseif(CMAKE_CROSSCOMPILING)
  message(FATAL_ERROR "Unknown engine target: ${CMAKE_SYSTEM_NAME}")
else()
  add_test(NAME engine-contract COMMAND engine-contract)
endif()
add_custom_command(TARGET engine-contract POST_BUILD
  COMMAND "${CMAKE_COMMAND}" "-Dartifact=$<TARGET_FILE:engine-contract>" -P "${CMAKE_CURRENT_SOURCE_DIR}/size.cmake"
  VERBATIM)
