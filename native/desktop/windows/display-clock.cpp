#include "display-clock.hpp"

#include <windows.h>

#include <dwmapi.h>

#include <chrono>
#include <utility>

namespace lc::desktop {
namespace {
using Clock = std::chrono::steady_clock;
using WaitForClock = DWORD(WINAPI *)(UINT, const HANDLE *, DWORD);
constexpr DWORD longestWait = 100;
/** Without a display that answers, such as one that is switched off. */
constexpr std::chrono::milliseconds withoutDisplay{16};

/** Since Windows 11. It follows displays of different and of changing rates, where DwmFlush follows one. */
WaitForClock findClock() {
  auto *const library = LoadLibraryExW(L"dcomp.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (library == nullptr)
    return nullptr;
  // The library stays for as long as the program.
  return reinterpret_cast<WaitForClock>(
      reinterpret_cast<void (*)()>(GetProcAddress(library, "DCompositionWaitForCompositorClock")));
}
} // namespace

DisplayClock::~DisplayClock() {
  {
    const std::scoped_lock lock(mutex_);
    stopping_ = true;
  }
  changed_.notify_one();
  thread_.join();
}

void DisplayClock::ask(const std::shared_ptr<compositor::PictureRoot> &root) {
  {
    const std::scoped_lock lock(mutex_);
    asked_.emplace_back(root);
  }
  changed_.notify_one();
}

void DisplayClock::run() {
  const auto clock = findClock();
  auto last = Clock::now();
  for (;;) {
    {
      std::unique_lock lock(mutex_);
      changed_.wait(lock, [this] { return stopping_ || !asked_.empty(); });
      if (stopping_)
        return;
    }
    const bool refreshed = clock != nullptr ? clock(0, nullptr, longestWait) == 0 : SUCCEEDED(DwmFlush());
    // No display is this fast, so the wait was none.
    if (!refreshed || Clock::now() - last < std::chrono::milliseconds(1))
      std::this_thread::sleep_for(withoutDisplay);
    last = Clock::now();
    std::vector<std::weak_ptr<compositor::PictureRoot>> asked;
    {
      const std::scoped_lock lock(mutex_);
      asked = std::exchange(asked_, {});
    }
    for (const auto &each : asked)
      if (const auto root = each.lock())
        root->refreshed();
  }
}
} // namespace lc::desktop
