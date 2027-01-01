// A compositor on a thread of its own that follows the refresh of the display its view is on.
#pragma once

#include "../executor.hpp"

#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>

@class LCRefresh;

namespace lc::compositor {
struct DisplayOptions {
  /** Called on the compositor's thread after results arrive. It must not block. */
  std::function<void()> notify = nullptr;
  /** The clock of every message's time, in milliseconds. */
  std::function<double()> clock;
};

/** As ThreadExecutor, with a display for a clock. It draws only while something changes. Create and destroy it
 * on the thread of the view. Destroying it ends the thread without handling what still waits. */
class DisplayExecutor final : public Executor {
public:
  DisplayExecutor(NSView *view, OpenPainter open, DisplayOptions options);
  DisplayExecutor(const DisplayExecutor &) = delete;
  DisplayExecutor &operator=(const DisplayExecutor &) = delete;
  ~DisplayExecutor() override;
  void post(Message message) override;
  std::vector<Result> drain() override;
  void finish() override;

private:
  std::mutex mutex_;
  std::condition_variable handled_;
  std::vector<Message> waiting_;
  std::vector<Result> results_;
  std::uint64_t postCount_ = 0, handledCount_ = 0;
  bool stopping_ = false;
  /** Of the compositor's thread, while it runs. */
  CFRunLoopRef loop_ = nullptr;
  CFRunLoopSourceRef posted_ = nullptr;

  // Only for the compositor's thread.
  DisplayOptions options_;
  CADisplayLink *link_;
  CFRunLoopTimerRef fallback_ = nullptr;
  std::unique_ptr<Compositor> compositor_;

  std::thread thread_;

  void run(const OpenPainter &open);
  void handle();
  void present(double time);
  void publish(std::size_t count);
  void pace();
  void wake();
  friend void refresh(DisplayExecutor &executor, CADisplayLink *link);
};
} // namespace lc::compositor
