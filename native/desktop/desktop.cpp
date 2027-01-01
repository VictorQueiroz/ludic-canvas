#include "desktop.hpp"

#include <future>
#include <iostream>

namespace lc::desktop {
void Desktop::post(std::function<void()> work) {
  // Nothing above it could handle an exception: the caller is the platform's loop.
  queue([work = std::move(work)] {
    try {
      work();
    } catch (const std::exception &error) {
      std::cerr << error.what() << '\n';
    }
  });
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
  options.closed = [this, id] { post([this, id] { close(id); }); };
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
