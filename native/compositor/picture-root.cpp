#include "picture-root.hpp"

#include "offscreen.hpp"

namespace lc::compositor {
namespace {
/** A hidden window has no refresh. Its motion still has to end, and to be reported. */
constexpr std::chrono::milliseconds longestWait{250};
} // namespace

/** Notes what a picture will show, before it is drawn. */
class PictureRoot::Follower final : public Painter {
public:
  Follower(std::unique_ptr<Painter> painter, PictureRoot &root) : painter_(std::move(painter)), root_(root) {}
  Image upload(const AddImage &image) override { return painter_->upload(image); }
  bool draw(const Scene &scene, double now) override {
    root_.look(scene);
    return painter_->draw(scene, now);
  }
  bool sketch(const Scene &scene, double now) override { return painter_->sketch(scene, now); }
  bool capture(const Scene &scene, const Capture &capture) override { return painter_->capture(scene, capture); }

private:
  std::unique_ptr<Painter> painter_;
  PictureRoot &root_;
};

PictureRoot::PictureRoot(PictureOptions options) : clock_(options.clock) {
  ThreadOptions pace{.interval = longestWait, .clock = clock_};
  // Nothing is asked before the first message, and so not before someone owns this.
  if (options.ask)
    pace.ask = [this, ask = options.ask] { ask(weak_from_this()); };
  executor_ = std::make_unique<ThreadExecutor>([this, options = std::move(options)] { return open(options); },
                                               std::move(pace));
}

PictureRoot::~PictureRoot() = default;

std::unique_ptr<Painter> PictureRoot::open(const PictureOptions &options) {
  auto surface = Offscreen::open(options.egl, options.gles,
                                 [this, arrived = options.arrived](int width, int height, auto &&pixels) {
                                   {
                                     const std::scoped_lock lock(mutex_);
                                     ready_.emplace(Picture{width, height, std::forward<decltype(pixels)>(pixels)},
                                                    next_);
                                   }
                                   if (arrived)
                                     arrived();
                                 });
  if (!surface)
    return {};
  gl::Functions functions;
  if (!gl::load(functions, [&](const char *name) { return surface->find(name); }))
    return {};
  auto painter = GlPainter::create(std::move(surface), functions);
  return painter ? std::make_unique<Follower>(std::move(painter), *this) : nullptr;
}

void PictureRoot::look(const Scene &scene) {
  next_.sequence = scene.shown();
  next_.offsets.clear();
  for (const auto layer : scene.scrolled())
    if (const auto moved = scene.presented(layer, Property::translateY))
      next_.offsets[layer] = -*moved;
}

std::optional<Picture> PictureRoot::take() {
  std::optional<std::pair<Picture, Shown>> ready;
  {
    const std::scoped_lock lock(mutex_);
    ready = std::exchange(ready_, std::nullopt);
  }
  if (!ready)
    return {};
  taken_++;
  model_.show(std::move(ready->second), now());
  return std::move(ready->first);
}

bool PictureRoot::wheel(const WheelTurn &turn) {
  const auto input = model_.wheel(turn, now());
  if (input && input->distance != 0)
    send(*input);
  return input.has_value();
}

bool PictureRoot::drag(const Point &at) {
  const auto input = model_.drag(at, now());
  if (input)
    send(*input);
  return input.has_value();
}
} // namespace lc::compositor
