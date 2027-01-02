#include "executor.hpp"

#include <algorithm>
#include <iterator>

namespace lc::compositor {
void receiveAll(Compositor &compositor, std::vector<Message> &messages) {
  const auto last = std::ranges::find_if(messages.rbegin(), messages.rend(), [](const Message &message) {
    return std::holds_alternative<Present>(message);
  });
  for (auto at = messages.begin(); at != messages.end(); ++at)
    if (!std::holds_alternative<Present>(*at) || std::next(at) == last.base())
      compositor.receive(std::move(*at));
}

ThreadExecutor::ThreadExecutor(OpenPainter open, ThreadOptions options)
    : thread_([this, open = std::move(open), options = std::move(options)] { run(open, options); }) {}

ThreadExecutor::~ThreadExecutor() {
  {
    const std::scoped_lock lock(mutex_);
    stopping_ = true;
  }
  posted_.notify_one();
  thread_.join();
}

void ThreadExecutor::post(Message message) {
  {
    const std::scoped_lock lock(mutex_);
    waiting_.push_back(std::move(message));
    postCount_++;
  }
  posted_.notify_one();
}

std::vector<Result> ThreadExecutor::drain() {
  const std::scoped_lock lock(mutex_);
  return std::exchange(results_, {});
}

void ThreadExecutor::finish() {
  std::unique_lock lock(mutex_);
  handled_.wait(lock, [this, target = postCount_] { return handledCount_ >= target; });
}

void ThreadExecutor::refreshed() {
  {
    const std::scoped_lock lock(mutex_);
    refreshed_ = true;
  }
  posted_.notify_one();
}

void ThreadExecutor::run(const OpenPainter &open, const ThreadOptions &options) {
  Compositor compositor(open());
  const bool paced = options.interval.count() > 0 && options.clock;
  auto next = Clock::now();
  // A display stays ready until it gets a picture, also if nothing had changed when it said so.
  bool asked = false, ready = options.ask != nullptr;
  const auto ask = [&] {
    if (options.ask && !std::exchange(asked, true))
      options.ask();
  };
  std::vector<Message> batch;
  for (;;) {
    auto results = compositor.drain();
    const bool told = !results.empty();
    {
      const std::scoped_lock lock(mutex_);
      std::ranges::move(results, std::back_inserter(results_));
      handledCount_ += batch.size();
    }
    handled_.notify_all();
    if (told && options.notify)
      options.notify();
    batch.clear();

    const bool due = paced && compositor.due();
    if (due)
      ask();
    {
      std::unique_lock lock(mutex_);
      const auto news = [this] { return stopping_ || refreshed_ || !waiting_.empty(); };
      if (due)
        posted_.wait_until(lock, next, news);
      else
        posted_.wait(lock, news);
      if (stopping_)
        return;
      std::swap(batch, waiting_);
      if (std::exchange(refreshed_, false)) {
        ready = true;
        asked = false;
      }
    }
    receiveAll(compositor, batch);
    if (const auto now = Clock::now(); paced && compositor.due() && (ready || now >= next)) {
      ready = false;
      // Before drawing. Otherwise a picture that takes most of a refresh would miss the next one each time.
      ask();
      compositor.receive(Present{options.clock()});
      // A late picture starts a new rhythm instead of a burst.
      next = options.ask ? now + options.interval : std::max(next + options.interval, now);
    }
  }
}
} // namespace lc::compositor
