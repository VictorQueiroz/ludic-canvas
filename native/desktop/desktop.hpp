// A desktop host: windows and input on the main thread, and an application on its own. Each platform derives
// from Desktop and Window.
#pragma once

#include "window.hpp"

#include <chrono>
#include <filesystem>

namespace lc::desktop {
/** Premultiplied RGBA from the top left. */
struct Bitmap {
  int width = 0, height = 0;
  std::vector<std::uint8_t> pixels;
};

class Desktop {
public:
  Desktop() = default;
  Desktop(const Desktop &) = delete;
  Desktop &operator=(const Desktop &) = delete;
  virtual ~Desktop() = default;

  // For any thread.
  /** Runs work on the main thread, later and in order. */
  void post(std::function<void()> work);
  /** Runs work on the main thread and waits for it. It throws what the work throws. */
  void call(const std::function<void()> &work);
  /** Runs work with a window, if that still exists then. */
  void with(std::uint32_t id, std::function<void(Window &)> work);
  /** An image file's pixels. It throws if it cannot read them. */
  [[nodiscard]] virtual Bitmap decode(const std::string &bytes) = 0;
  /** An OpenGL ES library, and its second file if it has one. */
  [[nodiscard]] virtual std::pair<std::string, std::string> graphics() const = 0;

  // For the main thread.
  void after(std::chrono::milliseconds time, std::function<void()> work);
  /** Runs the main thread's loop until `stop`. */
  virtual void run() = 0;
  virtual void stop() = 0;
  Window &open(std::uint32_t id, Window::Options options);
  [[nodiscard]] Window *find(std::uint32_t id) const;
  /** Without a last window, the application is asked to end. */
  void close(std::uint32_t id);
  /** How many windows were left. */
  std::size_t closeAll();
  /** Asks the application to end, once. */
  void quit();
  /** Set it before `run`. */
  std::function<void()> quitting;

protected:
  /** From any thread. */
  virtual void queue(std::function<void()> work) = 0;
  /** From the main thread. */
  virtual void schedule(std::chrono::milliseconds time, std::function<void()> work) = 0;
  virtual std::unique_ptr<Window> make(const Window::Options &options) = 0;
  /** Calls `refreshed` of a window's root once, when its display is ready for another picture. From any thread. */
  virtual void awaitRefresh(std::uint32_t id, std::weak_ptr<compositor::PictureRoot> root) = 0;

private:
  std::map<std::uint32_t, std::unique_ptr<Window>> windows_;
  bool asked_ = false;
};

/** Runs the bundle of `arguments`, or the one beside the program, until it ends. The program's exit status. */
int run(Desktop &desktop, const std::filesystem::path &program, std::span<const std::string> arguments);
} // namespace lc::desktop
