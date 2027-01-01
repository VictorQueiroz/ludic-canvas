// One root in a view: its pictures, and the text fields and scrollbars that move with them.
#pragma once

#include "display-executor.hpp"

#include <string>

namespace lc::compositor {
/** Where a text field belongs in a picture, in points, if its region is not scrolled. */
struct FieldPlace {
  std::uint32_t key = 0;
  /** The scroll region's layer that the field is in, or zero. */
  std::uint32_t layer = 0;
  double x = 0, y = 0;
};
/** A region that scrolls without its application, in points. Regions do not overlap. */
struct RegionArea {
  std::uint32_t layer = 0;
  NSRect viewport = NSZeroRect;
  double content = 0;
  /** What is scrolled sideways belongs to the application. */
  bool sideways = false;
};
/** A field on the view's thread, in points of the root's view. */
struct FieldView {
  /** Contains only the field, and cuts it off at `viewport`. */
  NSView *host = nil, *field = nil;
  NSRect viewport = NSZeroRect;
  /** Where the field lies if its place is `origin`. */
  NSRect frame = NSZeroRect;
  NSPoint origin = NSZeroPoint;
};
struct RootOptions {
  /** An OpenGL ES library, and its second file if it has one. */
  std::string egl, gles;
  /** The clock of every message, in milliseconds. */
  std::function<double()> clock;
  /** As DisplayOptions. */
  std::function<void()> notify = nullptr;
};
struct RootState;

/** Create and destroy it on the view's thread, and destroy it before the view. */
class WindowRoot {
public:
  WindowRoot(NSView *view, RootOptions options);
  WindowRoot(const WindowRoot &) = delete;
  WindowRoot &operator=(const WindowRoot &) = delete;
  ~WindowRoot();

  // From any thread.
  void send(Message message) { executor_->post(std::move(message)); }
  void finish() { executor_->finish(); }
  [[nodiscard]] std::vector<Result> drain() { return executor_->drain(); }
  /** Every field of a commit and of those after it. They move when its picture shows. */
  void place(std::uint64_t sequence, std::vector<FieldPlace> fields);
  void regions(std::vector<RegionArea> regions);

  // On the view's thread.
  /** Pixels for each point. */
  void scale(double scale);
  /** Puts a field where the picture on screen has it, or where `view` says if that does not show it. */
  void hold(std::uint32_t key, const FieldView &view);
  void letGo(std::uint32_t key);
  /** Scrolls the region at a point, without its application. False if there is none, or the input is not for it. */
  bool wheel(NSPoint at, NSEvent *event);
  /** Takes hold of a scrollbar. False if none shows there. */
  bool press(NSPoint at);
  /** Moves the scrollbar that is held. False if none is. */
  bool drag(NSPoint at);
  bool release();

private:
  RootOptions options_;
  std::shared_ptr<RootState> state_;
  std::unique_ptr<DisplayExecutor> executor_;
};
} // namespace lc::compositor
