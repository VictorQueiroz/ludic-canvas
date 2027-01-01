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

add_library(compositor_core STATIC compositor.cpp painter.cpp scene.cpp scroll.cpp)
target_link_libraries(compositor_core PUBLIC compositor_motion)
# WebAssembly has no exceptions, so the compiler refuses them everywhere.
target_compile_options(compositor_core PUBLIC -fno-exceptions)
# Messages from JavaScript. The tests that compare platforms hand them to the native program too.
add_library(compositor_wire STATIC wire.cpp)
target_link_libraries(compositor_wire PUBLIC compositor_core)
lc_strict_warnings(compositor_motion compositor_core compositor_wire)

if(CMAKE_SYSTEM_NAME STREQUAL "WASI")
  target_compile_options(compositor_motion PUBLIC -fno-exceptions)
  if(NOT CMAKE_CXX_COMPILER_TARGET STREQUAL "wasm32-wasip1")
    message(FATAL_ERROR "Use the single-thread wasm32-wasip1 toolchain")
  endif()
  # As the engine's module: a trap without the text formatting runtime.
  add_executable(compositor-web web.cpp ../engine/diagnostics.cpp)
  set_target_properties(compositor-web PROPERTIES OUTPUT_NAME compositor SUFFIX ".wasm")
  target_link_libraries(compositor-web PRIVATE compositor_wire)
  lc_strict_warnings(compositor-web)
  target_link_options(compositor-web PRIVATE --no-wasm-opt -mexec-model=reactor -Wl,--strip-all
    -Wl,--wrap=_ZSt9terminatev)
  return()
endif()

find_package(Threads REQUIRED)
# Only platforms that shape text themselves need it. Browsers draw glyphs from atlases.
add_library(compositor_glyphs STATIC glyphs.cpp)
target_link_libraries(compositor_glyphs PUBLIC compositor_core)
lc_strict_warnings(compositor_glyphs)
add_library(compositor_thread STATIC executor.cpp)
target_link_libraries(compositor_thread PUBLIC compositor_core Threads::Threads)

add_executable(compositor-contract contract.cpp)
target_link_libraries(compositor-contract PRIVATE compositor_wire)
add_executable(executor-contract executor-contract.cpp)
target_link_libraries(executor-contract PRIVATE compositor_thread)
add_library(compositor_offscreen STATIC egl.cpp offscreen.cpp)
target_link_libraries(compositor_offscreen PUBLIC compositor_core ${CMAKE_DL_LIBS} $<$<PLATFORM_ID:Windows>:user32>)
# A root for a window that shows finished pictures itself.
add_library(compositor_pictures STATIC picture-root.cpp root-model.cpp)
target_link_libraries(compositor_pictures PUBLIC compositor_offscreen compositor_thread)
add_executable(root-contract root-contract.cpp)
target_link_libraries(root-contract PRIVATE compositor_pictures)
add_executable(gl-contract gl-contract.cpp)
target_link_libraries(gl-contract PRIVATE compositor_offscreen compositor_thread compositor_glyphs)
add_executable(capture capture.cpp)
target_link_libraries(capture PRIVATE compositor_offscreen compositor_wire)
if(WIN32)
  # Microsoft's library marks the standard fopen as deprecated.
  target_compile_definitions(capture PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
if(APPLE)
  add_subdirectory(macos)
endif()
# The macOS host's own contract for the shared frame reader.
add_executable(display-list-contract ../portable/layer-test.cpp)
lc_strict_warnings(compositor_pictures root-contract compositor_offscreen gl-contract capture compositor_thread executor-contract
  compositor-contract display-list-contract)

enable_testing()
add_test(NAME compositor-contract COMMAND compositor-contract)
add_test(NAME executor-contract COMMAND executor-contract)
add_test(NAME root-contract COMMAND root-contract)
add_test(NAME display-list-contract COMMAND display-list-contract)
# ANGLE or Mesa. Without them, the tests that draw are left out.
set(LC_EGL "" CACHE STRING "An EGL library")
set(LC_GLES "${LC_EGL}" CACHE STRING "Its OpenGL ES library, if that is another file")
if(LC_EGL)
  add_test(NAME gl-contract COMMAND gl-contract "${LC_EGL}" "${LC_GLES}")
  # A driver that waits for itself must not hold up the build. What a driver leaks is not ours; the
  # contract counts the painter's own objects.
  set_tests_properties(gl-contract PROPERTIES TIMEOUT 60 ENVIRONMENT ASAN_OPTIONS=detect_leaks=0)
endif()
if(APPLE)
  # Its first part needs no graphics library.
  add_test(NAME window-contract COMMAND window-contract "${LC_EGL}" "${LC_GLES}")
  set_tests_properties(window-contract PROPERTIES TIMEOUT 120 ENVIRONMENT ASAN_OPTIONS=detect_leaks=0)
endif()
