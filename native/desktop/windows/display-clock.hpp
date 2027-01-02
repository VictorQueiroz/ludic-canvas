// The refreshes of the computer's displays, for every window.
#pragma once

#include "compositor/picture-root.hpp"

#include <condition_variable>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

namespace lc::desktop {
/** Waits on a thread of its own, and only while a picture is asked for. */
class DisplayClock {
public:
  DisplayClock() : thread_([this] { run(); }) {}
  DisplayClock(const DisplayClock &) = delete;
  DisplayClock &operator=(const DisplayClock &) = delete;
  ~DisplayClock();
  /** Calls `refreshed` once at the next refresh, if the root still exists. */
  void ask(const std::shared_ptr<compositor::PictureRoot> &root);

private:
  std::mutex mutex_;
  std::condition_variable changed_;
  std::vector<std::weak_ptr<compositor::PictureRoot>> asked_;
  bool stopping_ = false;
  std::thread thread_;

  void run();
};
} // namespace lc::desktop
