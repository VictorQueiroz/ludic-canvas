#include "desktop.hpp"

#include <future>
#include <iostream>
#include <memory>

namespace lc::desktop {
namespace {
/** Nothing above the work could handle an exception: the caller is the platform's loop. */
std::function<void()> guarded(std::function<void()> work) {
  return [work = std::make_shared<const std::function<void()>>(std::move(work))] {
    try {
      (*work)();
    } catch (const std::exception &error) {
      std::cerr << error.what() << '\n';
    }
  };
}
} // namespace

void Desktop::post(std::function<void()> work) { queue(guarded(std::move(work))); }

void Desktop::after(std::chrono::milliseconds time, std::function<void()> work) {
  schedule(time, guarded(std::move(work)));
}

void Desktop::call(const std::function<void()> &work) {
  std::packaged_task<void()> task(work);
  auto done = task.get_future();
  queue([&task] { task(); });
  done.get();
}

void Desktop::with(std::uint32_t id, std::function<void(Window &)> work) {
  post([this, id, work = std::move(work)] {
    if (auto *const window = find(id))
      work(*window);
  });
}

Window &Desktop::open(std::uint32_t id, Window::Options options) {
  options.pictures.arrived = [this, id] { with(id, [](Window &window) { window.refresh(); }); };
  options.pictures.ask = [this, id](std::weak_ptr<compositor::PictureRoot> root) { awaitRefresh(id, std::move(root)); };
  options.closed = [this, id, closed = std::move(options.closed)] {
    if (closed)
      closed();
    // Later, because the window is still busy with its event.
    post([this, id] { close(id); });
  };
  return *windows_.insert_or_assign(id, make(options)).first->second;
}

Window *Desktop::find(std::uint32_t id) const {
  const auto found = windows_.find(id);
  return found == windows_.end() ? nullptr : found->second.get();
}

void Desktop::close(std::uint32_t id) {
  if (windows_.erase(id) != 0 && windows_.empty())
    quit();
}

std::size_t Desktop::closeAll() {
  asked_ = true;
  const auto left = windows_.size();
  windows_.clear();
  return left;
}

void Desktop::quit() {
  if (std::exchange(asked_, true))
    return;
  if (quitting)
    quitting();
}
} // namespace lc::desktop
