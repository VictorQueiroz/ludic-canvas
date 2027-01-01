#include "layer-surface.hpp"

#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CVPixelBuffer.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <cstdio>

namespace lc::compositor {
namespace {
// From EGL_ANGLE_iosurface_client_buffer and egl.h.
constexpr unsigned ioSurface = 0x3454;
constexpr int plane = 0x345A, textureType = 0x345C, internalFormat = 0x345D, textureFormat = 0x3080,
              textureTarget = 0x3081, textureRgba = 0x305E, texture2d = 0x305F, bindTarget = 0x348D, bgra = 0x80E1;
constexpr unsigned fence = 0x30F9;
constexpr int flushFirst = 1, satisfied = 0x30F6;
/** A picture that takes this long will not come. */
constexpr std::uint64_t patience = 2'000'000'000;
} // namespace

std::unique_ptr<LayerSurface> LayerSurface::open(const std::string &egl, const std::string &gles, Show show) {
  auto context = Egl::open(egl, gles);
  if (!context)
    return {};
  std::unique_ptr<LayerSurface> surface(new LayerSurface(std::move(context), std::move(show)));
  // The painter needs a current context before its first picture has a size.
  surface->resize(1, 1);
  if (!surface->usable_) {
    std::fprintf(stderr, "%s cannot draw to an IOSurface\n", egl.c_str());
    return {};
  }
  return surface;
}

LayerSurface::~LayerSurface() { release(); }

void LayerSurface::release() {
  std::ignore = egl_->use(nullptr);
  for (const auto &buffer : buffers_)
    drop(buffer);
  buffers_.clear();
}

void LayerSurface::drop(const Buffer &buffer) const {
  egl_->destroy(buffer.surface);
  CFRelease(buffer.pixels);
}

LayerSurface::Buffer LayerSurface::create() const {
  NSDictionary *const properties = @{
    (__bridge NSString *)kIOSurfaceWidth : @(width_),
    (__bridge NSString *)kIOSurfaceHeight : @(height_),
    (__bridge NSString *)kIOSurfaceBytesPerElement : @4,
    (__bridge NSString *)kIOSurfacePixelFormat : @(kCVPixelFormatType_32BGRA),
  };
  auto *const pixels = IOSurfaceCreate((__bridge CFDictionaryRef)properties);
  if (pixels == nullptr)
    return {};
  // Colors mean the same as in a browser.
  IOSurfaceSetValue(pixels, kIOSurfaceColorSpace, kCGColorSpaceSRGB);
  int target = texture2d;
  egl_->entry<int(void *, void *, int, int *)>("GetConfigAttrib")(egl_->display(), egl_->config(), bindTarget, &target);
  const std::array attributes{Egl::widthAttribute, width_,        Egl::heightAttribute, height_, plane,          0,
                              textureTarget,       target,        internalFormat,       bgra,    textureFormat,  textureRgba,
                              textureType,         static_cast<int>(gl::unsignedByte), Egl::none};
  auto *const surface = egl_->entry<void *(void *, unsigned, void *, void *, const int *)>(
      "CreatePbufferFromClientBuffer")(egl_->display(), ioSurface, pixels, egl_->config(), attributes.data());
  if (surface == nullptr) {
    CFRelease(pixels);
    return {};
  }
  return {.pixels = pixels, .surface = surface};
}

void LayerSurface::resize(int width, int height) {
  if (width != width_ || height != height_) {
    release();
    width_ = width;
    height_ = height;
  }
  // A buffer that the window server still reads must not change.
  const auto free =
      std::ranges::find_if(buffers_, [](const Buffer &buffer) { return IOSurfaceIsInUse(buffer.pixels) == 0; });
  if (free != buffers_.end()) {
    std::rotate(free, std::next(free), buffers_.end());
  } else {
    // Whoever reads the oldest one keeps it after this list has let it go.
    if (buffers_.size() == most) {
      drop(buffers_.front());
      buffers_.erase(buffers_.begin());
    }
    const auto buffer = create();
    if (buffer.pixels == nullptr) {
      // Or the next picture would go to the one on screen.
      std::ignore = egl_->use(nullptr);
      usable_ = false;
      return;
    }
    buffers_.push_back(buffer);
  }
  usable_ = egl_->use(buffers_.back().surface);
}

bool LayerSurface::finish() const {
  const auto create = egl_->entry<void *(void *, unsigned, const std::intptr_t *)>("CreateSync");
  const auto wait = egl_->entry<int(void *, void *, int, std::uint64_t)>("ClientWaitSync");
  const auto destroy = egl_->entry<int(void *, void *)>("DestroySync");
  void *const sync = create(egl_->display(), fence, nullptr);
  if (sync == nullptr)
    return false;
  const bool done = wait(egl_->display(), sync, flushFirst, patience) == satisfied;
  destroy(egl_->display(), sync);
  return done;
}

bool LayerSurface::present() {
  // Core Animation shows an IOSurface as it is, and does not wait for drawing that is still under way.
  if (!usable_ || !finish())
    return false;
  show_(buffers_.back().pixels);
  return true;
}
} // namespace lc::compositor
