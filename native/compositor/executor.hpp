// Where a compositor runs. Both executors apply the same messages in the same order, so an application can
// move between them. Only a thread that falls behind skips pictures: it draws the newest one that waits.
#pragma once

#include "compositor.hpp"

#include <chrono>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <thread>

namespace lc::compositor {
/** Makes the painter, with its context current, on the thread that will use it. Null if it cannot. */
using OpenPainter = std::function<std::unique_ptr<Painter>()>;

class Executor {
public:
  Executor() = default;
  Executor(const Executor &) = delete;
  Executor &operator=(const Executor &) = delete;
  virtual ~Executor() = default;
  /** Messages posted by one thread are handled in that order. None is dropped. */
  virtual void post(Message message) = 0;
  /** The results since the last call. */
  virtual std::vector<Result> drain() = 0;
  /** Returns once everything this thread posted before has been handled. */
  virtual void finish() = 0;
};

/** On the caller's thread, at once. For a host without threads, and the fallback for one. */
class InlineExecutor final : public Executor {
public:
  explicit InlineExecutor(const OpenPainter &open) : compositor_(open()) {}
  void post(Message message) override { compositor_.receive(std::move(message)); }
  std::vector<Result> drain() override { return compositor_.drain(); }
  void finish() override {}

private:
  Compositor compositor_;
};

/** Hands over messages in order. Only the last picture of them can be seen, so the others are not drawn. */
void receiveAll(Compositor &compositor, std::vector<Message> &messages);

struct ThreadOptions {
  /** Called on the compositor's thread after results arrive. It must not block. */
  std::function<void()> notify = nullptr;
  /** Presents by itself this often while something changes. Zero leaves it to Present messages. */
  std::chrono::microseconds interval{0};
  /** The clock of every message's time, in milliseconds. Needed with an interval. */
  std::function<double()> clock = nullptr;
  /** Asks for one call of `refreshed` when the display is ready for another picture, while something changes and
   * once more after that. The interval is then the longest wait for it, because a hidden window may have no refresh. Called on the
   * compositor's thread. It must not block. */
  std::function<void()> ask = nullptr;
};

/** On a thread of its own, which creates, uses and frees everything that belongs to the graphics context.
 * Any thread may post. Destroying it ends the thread without handling what still waits. */
class ThreadExecutor final : public Executor {
public:
  explicit ThreadExecutor(OpenPainter open, ThreadOptions options = {});
  ThreadExecutor(const ThreadExecutor &) = delete;
  ThreadExecutor &operator=(const ThreadExecutor &) = delete;
  ~ThreadExecutor() override;
  void post(Message message) override;
  std::vector<Result> drain() override;
  void finish() override;
  /** The display is ready for the picture that was asked for. From any thread. */
  void refreshed();

private:
  using Clock = std::chrono::steady_clock;
  std::mutex mutex_;
  std::condition_variable posted_, handled_;
  std::vector<Message> waiting_;
  std::vector<Result> results_;
  std::uint64_t postCount_ = 0, handledCount_ = 0;
  bool stopping_ = false, refreshed_ = false;
  std::thread thread_;

  void run(const OpenPainter &open, const ThreadOptions &options);
};
} // namespace lc::compositor
