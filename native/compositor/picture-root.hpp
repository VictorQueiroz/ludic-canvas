// One root on a compositor's own thread, for a window that shows finished pictures itself. Each picture comes
// with the places of its text fields, so the window can show both in one step.
#pragma once

#include "executor.hpp"
#include "root-model.hpp"

#include <string>

namespace lc::compositor {
class PictureRoot;
struct Picture {
  int width = 0, height = 0;
  /** RGBA rows from the top, premultiplied. */
  std::vector<std::uint8_t> pixels;
};
struct PictureOptions {
  /** An OpenGL ES library, and its second file if it has one. */
  std::string egl, gles;
  /** The clock of every message, in milliseconds. */
  std::function<double()> clock;
  /** Asks for one call of the root's `refreshed`, at the next refresh of its display. Called on the compositor's
   * thread. It must not block. */
  std::function<void(std::weak_ptr<PictureRoot> root)> ask = nullptr;
  /** Called on the compositor's thread for every new picture. It must not block. */
  std::function<void()> arrived = nullptr;
};

/** Make it with `std::make_shared`. */
class PictureRoot : public std::enable_shared_from_this<PictureRoot> {
public:
  explicit PictureRoot(PictureOptions options);
  PictureRoot(const PictureRoot &) = delete;
  PictureRoot &operator=(const PictureRoot &) = delete;
  ~PictureRoot();

  // From any thread.
  void send(Message message) { executor_->post(std::move(message)); }
  void finish() { executor_->finish(); }
  void refreshed() { executor_->refreshed(); }
  [[nodiscard]] std::vector<Result> drain() { return executor_->drain(); }
  [[nodiscard]] double now() const { return clock_(); }
  [[nodiscard]] RootModel &model() { return model_; }
  [[nodiscard]] const RootModel &model() const { return model_; }

  // On the window's thread.
  /** The newest picture, if it has not been taken yet. From now on the model describes this one. */
  [[nodiscard]] std::optional<Picture> take();
  /** How many have been taken. */
  [[nodiscard]] std::uint64_t taken() const { return taken_; }
  /** As the model's, and the compositor hears of it. False for input that belongs to the application. */
  bool wheel(const WheelTurn &turn);
  bool drag(const Point &at);

private:
  class Follower;
  std::function<double()> clock_;
  RootModel model_;
  std::uint64_t taken_ = 0;
  std::mutex mutex_;
  /** The last picture that has been drawn, until the window takes it. */
  std::optional<std::pair<Picture, Shown>> ready_;
  /** What the next picture will show. Only for the compositor's thread. */
  Shown next_;
  /** The last member, so that its thread ends before the others go. */
  std::unique_ptr<ThreadExecutor> executor_;

  void look(const Scene &scene);
  [[nodiscard]] std::unique_ptr<Painter> open(const PictureOptions &options);
};
} // namespace lc::compositor
