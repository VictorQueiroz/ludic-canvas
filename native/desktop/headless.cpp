// The desktop host without a desktop, for tests: windows that nobody sees, with text fields that are only text.
// It runs on every platform, and checks everything that the platforms share.
#include "desktop.hpp"

#include <condition_variable>
#include <deque>
#include <iostream>

namespace {
using namespace lc::desktop;

class HiddenWindow final : public Window {
public:
  /** Runs work when a display would be ready for the next picture. */
  using Display = std::function<void(std::function<void()>)>;
  HiddenWindow(const Options &options, Display display) : Window(options), display_(std::move(display)) {
    resized(options.width, options.height, 1);
  }
  void refresh() override { std::ignore = root().take(); }
  void awaitRefresh() override {
    display_([shared = std::weak_ptr(sharedRoot())] {
      if (const auto root = shared.lock())
        root->refreshed();
    });
  }
  void cursor(const std::string & /*name*/) override {}
  void announce(const std::string & /*text*/) override {}
  bool type(const std::string &text) override {
    const auto field = fields_.find(focused());
    if (field == fields_.end())
      return false;
    field->second += text;
    edited(field->first, field->second, false);
    return true;
  }
  std::pair<lc::compositor::Point, std::string> shownField() override {
    for (const auto &node : nodes())
      if (const auto field = fields_.find(node.key()); field != fields_.end()) {
        const auto box = fieldBox(node);
        return {{box.x, box.y}, field->second};
      }
    throw std::runtime_error("No text field");
  }

protected:
  void show() override {
    std::map<std::uint32_t, std::string> next;
    for (const auto &node : nodes())
      if (node.editor()) {
        const auto before = fields_.find(node.key());
        next[node.key()] = before != fields_.end() && ahead(node.key()) ? before->second : node.text(lc::tag::editorValue);
      }
    fields_ = std::move(next);
  }
  void focusField(std::uint32_t /*key*/, bool /*select*/) override {}

private:
  Display display_;
  std::map<std::uint32_t, std::string> fields_;
};

class Headless final : public Desktop {
public:
  Headless(std::string egl, std::string gles) : egl_(std::move(egl)), gles_(std::move(gles)) {}
  /** Every image is a transparent one with the size that a PNG file gives. */
  Bitmap decode(const std::string &bytes) override {
    constexpr std::size_t widthAt = 16, heightAt = 20;
    const auto size = [&](std::size_t at) {
      unsigned value = 0;
      for (std::size_t i = at; i < at + 4; i++)
        value = (value << 8) | static_cast<unsigned char>(bytes.at(i));
      return static_cast<int>(value);
    };
    Bitmap result{.width = size(widthAt), .height = size(heightAt), .pixels = {}};
    if (result.width <= 0 || result.height <= 0 || result.width > 8192 || result.height > 8192)
      throw std::runtime_error("Invalid PNG size");
    result.pixels.resize(std::size_t{4} * static_cast<std::size_t>(result.width) *
                         static_cast<std::size_t>(result.height));
    return result;
  }
  [[nodiscard]] std::pair<std::string, std::string> graphics() const override { return {egl_, gles_}; }
  void schedule(std::chrono::milliseconds time, std::function<void()> work) override {
    {
      const std::scoped_lock lock(mutex_);
      later_.emplace(Clock::now() + time, std::move(work));
    }
    changed_.notify_one();
  }
  void run() override {
    std::unique_lock lock(mutex_);
    while (!stopped_) {
      if (!later_.empty() && later_.begin()->first <= Clock::now())
        work_.push_back(later_.extract(later_.begin()).mapped());
      if (work_.empty()) {
        const auto ready = [this] { return !work_.empty(); };
        if (later_.empty())
          changed_.wait(lock, ready);
        else
          changed_.wait_until(lock, later_.begin()->first, ready);
        continue;
      }
      const auto work = std::move(work_.front());
      work_.pop_front();
      lock.unlock();
      work();
      lock.lock();
    }
  }
  void stop() override { stopped_ = true; }

protected:
  void queue(std::function<void()> work) override {
    {
      const std::scoped_lock lock(mutex_);
      work_.push_back(std::move(work));
    }
    changed_.notify_one();
  }
  std::unique_ptr<Window> make(const Window::Options &options) override {
    return std::make_unique<HiddenWindow>(options, [this](std::function<void()> work) {
      schedule(std::chrono::milliseconds(16), std::move(work));
    });
  }

private:
  using Clock = std::chrono::steady_clock;
  std::string egl_, gles_;
  std::mutex mutex_;
  std::condition_variable changed_;
  std::deque<std::function<void()>> work_;
  std::multimap<Clock::time_point, std::function<void()>> later_;
  /** Only for the main thread. */
  bool stopped_ = false;
};
} // namespace

int main(int argc, char **argv) try {
  const std::vector<std::string> arguments(argv + 1, argv + argc);
  if (arguments.size() < 3) {
    std::cerr << "Use: ludic-headless <EGL library> <OpenGL ES library> <bundle> [--test]\n";
    return 2;
  }
  Headless desktop(arguments[0], arguments[1]);
  return lc::desktop::run(desktop, argv[0], std::span(arguments).subspan(2));
} catch (const std::exception &error) {
  std::cerr << error.what() << '\n';
  return 1;
}
