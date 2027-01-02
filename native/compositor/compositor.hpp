// One root's compositor. It is only ever used by the thread that owns its graphics context.
#pragma once

#include "scene.hpp"

namespace lc::compositor {
/** Draws scenes with one graphics context, which is current whenever a method runs. */
class Painter {
public:
  Painter() = default;
  Painter(const Painter &) = delete;
  Painter &operator=(const Painter &) = delete;
  virtual ~Painter() = default;
  /** Null if the image does not fit. The painter frees an image when its last owner lets go. */
  virtual Image upload(const AddImage &image) = 0;
  /** False if the context is lost. */
  virtual bool draw(const Scene &scene, double now) = 0;
  /** Draws part of a layer alone. False if the context is lost. */
  virtual bool capture(const Scene &scene, const Capture &capture) = 0;
  /** Draws a scene without giving up a larger surface. False if the context is lost. */
  virtual bool sketch(const Scene &scene, double now) = 0;
};

class Compositor {
public:
  /** Null stands for a context that could not be created. */
  explicit Compositor(std::unique_ptr<Painter> painter);
  void receive(Message &&message);
  [[nodiscard]] std::vector<Result> drain() { return std::exchange(results_, {}); }
  /** True if presenting again would show something else: a change, or motion. */
  [[nodiscard]] bool due() const { return painter_ && (changed_ || scene_.moving()); }

private:
  // Images outlive nothing: the scene and the table release them before the painter goes.
  std::unique_ptr<Painter> painter_;
  Scene scene_;
  Scene::Reader::Images images_;
  Scene::Reader::Texts texts_;
  std::vector<Result> results_;
  bool changed_ = false;

  void handle(const Commit &);
  void handle(const AddImage &);
  void handle(const ReleaseImage &);
  void handle(const AddText &);
  void handle(const ReleaseText &);
  void handle(const Omit &);
  void handle(const Capture &);
  void handle(const Sketch &);
  void handle(const Present &);
  template <class Input> void handle(const Input &input) {
    scene_.input(input, results_);
    changed_ = true;
  }
  void fail();
};
} // namespace lc::compositor
