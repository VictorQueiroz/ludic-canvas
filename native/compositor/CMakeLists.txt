cmake_minimum_required(VERSION 3.28)
project(LudicCompositor LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
include("${CMAKE_CURRENT_SOURCE_DIR}/../../cmake/Warnings.cmake")
if(WIN32)
  # Microsoft's library insists on a newer Clang than CI's machines carry.
  add_compile_definitions(_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH)
endif()

# The engine's motion code, without its scene or Yoga. Positions must equal the TypeScript
# reference exactly, so the compiler may not fuse a * b + c into one rounding.
add_library(compositor_motion STATIC ../engine/motion/curves.cpp ../engine/motion/sample.cpp
  ../engine/motion/spring.cpp)
target_include_directories(compositor_motion PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/../engine")
target_compile_options(compositor_motion PUBLIC -ffp-contract=off)

add_executable(compositor-contract contract.cpp)
target_link_libraries(compositor-contract PRIVATE compositor_motion)
# WebAssembly has none, so the compiler refuses them everywhere.
target_compile_options(compositor-contract PRIVATE -fno-exceptions)
# The macOS host's own contract for the shared frame reader.
add_executable(display-list-contract ../portable/layer-test.cpp)
lc_strict_warnings(compositor_motion compositor-contract display-list-contract)

enable_testing()
add_test(NAME compositor-contract COMMAND compositor-contract)
add_test(NAME display-list-contract COMMAND display-list-contract)
