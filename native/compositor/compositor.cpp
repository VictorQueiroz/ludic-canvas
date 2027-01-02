#include "compositor.hpp"

#include <cmath>

namespace lc::compositor {
Compositor::Compositor(std::unique_ptr<Painter> painter) : painter_(std::move(painter)) {
  if (!painter_)
    results_.emplace_back(Failed{});
}

void Compositor::receive(Message &&message) {
  // Owned here, so a large frame is freed as soon as it is read.
  const Message owned = std::move(message);
  if (painter_)
    std::visit([this](const auto &value) { handle(value); }, owned);
  else if (const auto *commit = std::get_if<Commit>(&owned))
    results_.emplace_back(Refused{commit->sequence, Refusal::failed});
}

void Compositor::handle(const Commit &commit) {
  const auto refusal = scene_.apply(commit, images_, texts_, results_);
  if (refusal == Refusal::none)
    changed_ = true;
  else
    results_.emplace_back(Refused{commit.sequence, refusal});
}

void Compositor::handle(const AddImage &image) {
  // Without the image, the commit that names it is refused, which tells the producer.
  images_.erase(image.id);
  if (auto uploaded = painter_->upload(image))
    images_.emplace(image.id, std::move(uploaded));
}

void Compositor::handle(const ReleaseImage &image) { images_.erase(image.id); }

void Compositor::handle(const AddText &text) { texts_.insert_or_assign(text.id, text.run); }

void Compositor::handle(const ReleaseText &text) { texts_.erase(text.id); }

void Compositor::handle(const Omit &omit) {
  scene_.omit(omit.layers);
  changed_ = true;
}

void Compositor::handle(const Capture &capture) {
  const bool sized = capture.width > 0 && capture.height > 0 && capture.scale > 0 && std::isfinite(capture.x) &&
                     std::isfinite(capture.y) && std::isfinite(capture.width) && std::isfinite(capture.height) &&
                     std::isfinite(capture.scale) && std::isfinite(capture.time);
  if (!sized || !scene_.contains(capture.layer))
    return;
  scene_.advance(capture.time, results_);
  changed_ = true;
  if (!painter_->capture(scene_, capture))
    fail();
}

void Compositor::handle(const Sketch &sketch) {
  Scene scene;
  std::vector<Result> unused;
  const auto refusal = scene.apply(sketch.picture, images_, texts_, unused);
  if (refusal != Refusal::none) {
    results_.emplace_back(Refused{0, refusal});
    return;
  }
  changed_ = true;
  if (!painter_->sketch(scene, sketch.picture.time))
    fail();
}

void Compositor::handle(const Present &present) {
  scene_.advance(present.time, results_);
  changed_ = false;
  if (!painter_->draw(scene_, present.time))
    fail();
}

void Compositor::fail() {
  results_.emplace_back(Failed{});
  images_.clear();
  texts_.clear();
  scene_.clear();
  painter_.reset();
}
} // namespace lc::compositor
