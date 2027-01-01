// What every macOS host needs around its views.
#pragma once
#include "view.hpp"
#include <filesystem>
#include <string>

namespace lc {
/** Premultiplied RGBA from the top left. */
struct Bitmap {
  int width = 0, height = 0;
  std::vector<uint8_t> pixels;
};
Bitmap decodeImage(const std::filesystem::path &path);
NSString *ns(const std::string &s);
/** A window that contains only the surface, and is not shown yet. */
NSWindow *makeWindow(NSString *title, LCView *surface, LCDelegate *delegate);
void setCursor(const std::string &name);
void announce(LCView *surface, NSString *text);
void installMenu();
/** Makes -[NSApplication run] return, also when nothing else happens. Only for the main thread. */
void stopApplication();
} // namespace lc
