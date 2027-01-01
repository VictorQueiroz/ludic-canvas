#include "display-executor.hpp"

#include <algorithm>
#include <iterator>

namespace lc::compositor {
void refresh(DisplayExecutor &executor, CADisplayLink *link);
}

/** A display link needs an object to call. */
@interface LCRefresh : NSObject
- (instancetype)initWithExecutor:(lc::compositor::DisplayExecutor *)executor;
- (void)refresh:(CADisplayLink *)link;
@end

@implementation LCRefresh {
  lc::compositor::DisplayExecutor *_executor;
}
- (instancetype)initWithExecutor:(lc::compositor::DisplayExecutor *)executor {
  self = [super init];
  if (self)
    _executor = executor;
  return self;
}
- (void)refresh:(CADisplayLink *)link {
  lc::compositor::refresh(*_executor, link);
}
@end

namespace lc::compositor {
namespace {
/** A hidden window has no refresh. Its motion still has to end, and to be reported. */
constexpr double fallbackSeconds = 0.25;
constexpr double never = 1e10;
} // namespace

void refresh(DisplayExecutor &executor, CADisplayLink *link) {
  // The time at which this picture can be seen, on the clock of the messages. The two clocks differ by
  // however long the computer has slept.
  executor.present(executor.options_.clock() + ((link.targetTimestamp - CACurrentMediaTime()) * 1000));
}

DisplayExecutor::DisplayExecutor(NSView *view, OpenPainter open, DisplayOptions options)
    : options_(std::move(options)),
      link_([view displayLinkWithTarget:[[LCRefresh alloc] initWithExecutor:this] selector:@selector(refresh:)]),
      thread_([this, open = std::move(open)] { run(open); }) {}

DisplayExecutor::~DisplayExecutor() {
  {
    const std::scoped_lock lock(mutex_);
    stopping_ = true;
    wake();
  }
  thread_.join();
}

/** Called with the lock. Before the loop exists, the thread looks by itself. */
void DisplayExecutor::wake() {
  if (loop_ == nullptr)
    return;
  CFRunLoopSourceSignal(posted_);
  CFRunLoopWakeUp(loop_);
}

void DisplayExecutor::post(Message message) {
  const std::scoped_lock lock(mutex_);
  waiting_.push_back(std::move(message));
  postCount_++;
  wake();
}

std::vector<Result> DisplayExecutor::drain() {
  const std::scoped_lock lock(mutex_);
  return std::exchange(results_, {});
}

void DisplayExecutor::finish() {
  std::unique_lock lock(mutex_);
  handled_.wait(lock, [this, target = postCount_] { return handledCount_ >= target; });
}

void DisplayExecutor::run(const OpenPainter &open) {
  @autoreleasepool {
    pthread_setname_np("compositor");
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
    compositor_ = std::make_unique<Compositor>(open());
    CFRunLoopSourceContext source{};
    source.info = this;
    source.perform = [](void *executor) { static_cast<DisplayExecutor *>(executor)->handle(); };
    CFRunLoopTimerContext timer{};
    timer.info = this;
    fallback_ = CFRunLoopTimerCreate(
        nullptr, never, fallbackSeconds, 0, 0,
        [](CFRunLoopTimerRef, void *info) {
          auto &executor = *static_cast<DisplayExecutor *>(info);
          executor.present(executor.options_.clock());
        },
        &timer);
    CFRunLoopAddTimer(CFRunLoopGetCurrent(), fallback_, kCFRunLoopDefaultMode);
    link_.paused = YES;
    [link_ addToRunLoop:NSRunLoop.currentRunLoop forMode:NSDefaultRunLoopMode];
    {
      const std::scoped_lock lock(mutex_);
      posted_ = CFRunLoopSourceCreate(nullptr, 0, &source);
      CFRunLoopAddSource(CFRunLoopGetCurrent(), posted_, kCFRunLoopDefaultMode);
      loop_ = CFRunLoopGetCurrent();
      wake();
    }
  }
  const auto stopping = [this] {
    const std::scoped_lock lock(mutex_);
    return stopping_;
  };
  while (!stopping())
    @autoreleasepool {
      CFRunLoopRunInMode(kCFRunLoopDefaultMode, never, 1);
    }
  @autoreleasepool {
    {
      const std::scoped_lock lock(mutex_);
      loop_ = nullptr;
    }
    [link_ invalidate];
    link_ = nil;
    CFRunLoopTimerInvalidate(fallback_);
    CFRelease(fallback_);
    CFRunLoopSourceInvalidate(posted_);
    CFRelease(posted_);
    compositor_.reset();
  }
}

void DisplayExecutor::handle() {
  std::vector<Message> messages;
  {
    const std::scoped_lock lock(mutex_);
    if (stopping_)
      return;
    std::swap(messages, waiting_);
  }
  receiveAll(*compositor_, messages);
  publish(messages.size());
  pace();
}

void DisplayExecutor::present(double time) {
  if (compositor_->due())
    compositor_->receive(Present{time});
  publish(0);
  link_.paused = !compositor_->due();
  CFRunLoopTimerSetNextFireDate(fallback_, link_.paused ? never : CFAbsoluteTimeGetCurrent() + fallbackSeconds);
}

/** Starts the refreshes if something has to be drawn. The pictures stop them again. */
void DisplayExecutor::pace() {
  if (!link_.paused || !compositor_->due())
    return;
  link_.paused = NO;
  CFRunLoopTimerSetNextFireDate(fallback_, CFAbsoluteTimeGetCurrent() + fallbackSeconds);
}

void DisplayExecutor::publish(std::size_t count) {
  auto results = compositor_->drain();
  const bool news = !results.empty();
  {
    const std::scoped_lock lock(mutex_);
    std::ranges::move(results, std::back_inserter(results_));
    handledCount_ += count;
  }
  handled_.notify_all();
  if (news && options_.notify)
    options_.notify();
}
} // namespace lc::compositor
