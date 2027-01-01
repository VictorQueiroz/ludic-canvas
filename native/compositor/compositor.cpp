#include "compositor.hpp"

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
