#include "offscreen.hpp"

#include <algorithm>
#include <cstdio>
#include <tuple>
#include <utility>

namespace lc::compositor {
std::unique_ptr<Offscreen> Offscreen::open(const std::string &egl, const std::string &gles, Capture capture) {
  auto context = Egl::open(egl, gles);
  if (!context)
    return {};
  std::unique_ptr<Offscreen> result(new Offscreen(std::move(context), std::move(capture)));
  result->resize(1, 1);
  if (result->surface_ == nullptr) {
    std::fprintf(stderr, "%s has no offscreen surface\n", egl.c_str());
    return {};
  }
  return result;
}

Offscreen::~Offscreen() {
  std::ignore = egl_->use(nullptr);
  egl_->destroy(surface_);
}

void Offscreen::resize(int width, int height) {
  if (width == width_ && height == height_)
    return;
  width_ = width;
  height_ = height;
  auto *const next = egl_->pixels(width, height);
  const bool usable = next != nullptr && egl_->use(next);
  egl_->destroy(surface_);
  surface_ = usable ? next : nullptr;
}

bool Offscreen::present() {
  const auto read =
      reinterpret_cast<void (*)(int, int, int, int, unsigned, unsigned, void *)>(egl_->find("glReadPixels"));
  const auto error = reinterpret_cast<unsigned (*)()>(egl_->find("glGetError"));
  if (surface_ == nullptr || read == nullptr || error == nullptr)
    return false;
  const auto row = static_cast<std::size_t>(width_) * 4;
  std::vector<std::uint8_t> pixels(row * static_cast<std::size_t>(height_));
  read(0, 0, width_, height_, gl::rgba, gl::unsignedByte, pixels.data());
  // OpenGL's rows start at the bottom.
  for (std::size_t top = 0, bottom = pixels.size() - row; top < bottom; top += row, bottom -= row)
    std::swap_ranges(pixels.begin() + static_cast<std::ptrdiff_t>(top),
                     pixels.begin() + static_cast<std::ptrdiff_t>(top + row),
                     pixels.begin() + static_cast<std::ptrdiff_t>(bottom));
  if (const unsigned code = error(); code != 0) {
    std::fprintf(stderr, "OpenGL ES error 0x%x\n", code);
    return false;
  }
  if (capture_)
    capture_(width_, height_, std::move(pixels));
  return true;
}
} // namespace lc::compositor
