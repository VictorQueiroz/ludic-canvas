# A window on macOS: pictures for Core Animation, and the display's own clock.
enable_language(OBJCXX)
set(CMAKE_OBJCXX_STANDARD 23)
set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
set(CMAKE_OBJCXX_EXTENSIONS OFF)
add_library(compositor_window STATIC core-text.mm display-executor.mm layer-surface.mm window-root.mm)
target_compile_options(compositor_window PUBLIC $<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>)
target_link_libraries(compositor_window PUBLIC compositor_offscreen compositor_thread compositor_glyphs "-framework AppKit"
  "-framework CoreGraphics" "-framework CoreText" "-framework IOSurface" "-framework QuartzCore")
add_executable(window-contract window-contract.mm)
target_link_libraries(window-contract PRIVATE compositor_window)
lc_strict_warnings(compositor_window window-contract)
