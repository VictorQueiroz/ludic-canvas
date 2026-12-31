cmake_minimum_required(VERSION 3.28)
project(LudicEngine LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(CheckCXXSourceCompiles)
include("${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/Warnings.cmake")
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

set(YOGA_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../.toolchain/yoga")
file(GLOB_RECURSE YOGA_SOURCES CONFIGURE_DEPENDS "${YOGA_ROOT}/yoga/*.cpp")
add_library(engine_yoga STATIC ${YOGA_SOURCES})
target_include_directories(engine_yoga SYSTEM PUBLIC "${YOGA_ROOT}")
target_compile_options(engine_yoga PRIVATE -fno-exceptions -w)

add_library(lc_engine STATIC motion/timeline.cpp motion/channels.cpp motion/derived.cpp motion/curves.cpp motion/sample.cpp motion/spring.cpp range.cpp scene.cpp abi.cpp mutations.cpp layout.cpp)
target_include_directories(lc_engine PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}")
target_link_libraries(lc_engine PUBLIC engine_yoga)
# Motion samples must equal the TypeScript reference exactly. Clang fuses a * b + c
# into one rounding by default where the target has the instruction, as arm64 does.
target_compile_options(lc_engine PUBLIC -ffp-contract=off)
find_program(NODE node REQUIRED)
file(GLOB MOTION_REFERENCE CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/../../src/motion/*.ts")
add_custom_command(OUTPUT motion-vectors.inc
  COMMAND "${NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/motion-vectors.ts" "${CMAKE_CURRENT_BINARY_DIR}/motion-vectors.inc"
  DEPENDS motion-vectors.ts ${MOTION_REFERENCE} VERBATIM)
# A named target lets static analysis generate the vectors without a full build.
add_custom_target(motion-vectors DEPENDS motion-vectors.inc)
add_executable(engine-contract timeline-contract.cpp channel-contract.cpp motion-contract.cpp motion-vectors.inc contract.cpp lifecycle.cpp mutation-contract.cpp layout-contract.cpp)
target_include_directories(engine-contract PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(engine-contract PRIVATE lc_engine)
add_dependencies(engine-contract motion-vectors)
lc_strict_warnings(lc_engine engine-contract)

enable_testing()
if(CMAKE_SYSTEM_NAME STREQUAL "WASI")
  target_compile_options(lc_engine PUBLIC -fno-exceptions)
  set_target_properties(engine-contract PROPERTIES SUFFIX ".wasm")
  if(NOT CMAKE_CXX_COMPILER_TARGET STREQUAL "wasm32-wasip1")
    message(FATAL_ERROR "Use the single-thread wasm32-wasip1 toolchain")
  endif()
  # Separate shipping target: no test main, vectors or contract export.
  add_executable(engine-reactor diagnostics.cpp)
  set_target_properties(engine-reactor PROPERTIES OUTPUT_NAME engine SUFFIX ".wasm")
  target_link_libraries(engine-reactor PRIVATE lc_engine)
  lc_strict_warnings(engine-reactor)
  # Clang runs any wasm-opt on PATH, which would make the packaged bytes depend on the machine.
  target_link_options(engine-reactor PRIVATE --no-wasm-opt -mexec-model=reactor -Wl,--strip-all
    -Wl,--undefined=lc_open -Wl,--wrap=_ZSt9terminatev)
  target_sources(engine-contract PRIVATE diagnostics.cpp)
  set_source_files_properties("${YOGA_ROOT}/yoga/debug/Log.cpp" PROPERTIES COMPILE_OPTIONS "-include;${CMAKE_CURRENT_SOURCE_DIR}/quiet.hpp")
  target_link_options(engine-contract PRIVATE -Wl,--wrap=_ZSt9terminatev)
  target_link_options(engine-contract PRIVATE -mexec-model=reactor -Wl,--strip-all)
  add_test(NAME engine-contract COMMAND "${NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/run.ts" "$<TARGET_FILE:engine-contract>")
elseif(CMAKE_CROSSCOMPILING)
  message(FATAL_ERROR "Unknown engine target: ${CMAKE_SYSTEM_NAME}")
else()
  add_test(NAME engine-contract COMMAND engine-contract)
endif()
add_custom_command(TARGET engine-contract POST_BUILD
  COMMAND "${CMAKE_COMMAND}" "-Dartifact=$<TARGET_FILE:engine-contract>" -P "${CMAKE_CURRENT_SOURCE_DIR}/size.cmake"
  VERBATIM)
