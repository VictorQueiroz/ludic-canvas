add_executable(ludic-desktop WIN32 main.cpp access.cpp display-clock.cpp window.cpp ludic.manifest)
target_link_libraries(ludic-desktop PRIVATE ludic_desktop comctl32 dwmapi gdi32 imm32 ole32 oleacc oleaut32 shlwapi uiautomationcore user32
  uuid windowscodecs)
set_source_files_properties(main.cpp access.cpp display-clock.cpp window.cpp PROPERTIES COMPILE_OPTIONS "-fexceptions")
target_compile_definitions(ludic-desktop PRIVATE UNICODE _UNICODE)
# A program without a console, whose output a test can still read.
target_link_options(ludic-desktop PRIVATE -Wl,/entry:mainCRTStartup)
lc_strict_warnings(ludic-desktop)
