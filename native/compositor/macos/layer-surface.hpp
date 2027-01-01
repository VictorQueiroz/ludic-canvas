// Pictures for Core Animation. Each is an IOSurface, which a layer shows without a copy.
#pragma once

#include "../egl.hpp"
#include "../painter.hpp"

#import <IOSurface/IOSurfaceRef.h>

#include <functional>

namespace lc::compositor {
class LayerSurface final : public Surface {
public:
  /** Receives each picture on the compositor's thread, once the graphics card has finished it. So the caller
   * can show it together with whatever else belongs to it. Its first row is the bottom of the picture. */
  using Show = std::function<void(IOSurfaceRef picture)>;

  /** Null, with a line on stderr, if the library cannot draw to an IOSurface. */
  static std::unique_ptr<LayerSurface> open(const std::string &egl, const std::string &gles, Show show);
  ~LayerSurface() override;
  LayerSurface(const LayerSurface &) = delete;
  LayerSurface &operator=(const LayerSurface &) = delete;
  void resize(int width, int height) override;
  bool present() override;
  /** The address of an OpenGL ES function, or null. */
  [[nodiscard]] void *find(const char *name) const { return egl_->find(name); }

private:
  struct Buffer {
    IOSurfaceRef pixels = nullptr;
    Egl::Name surface = nullptr;
  };
  /** One on screen, one on its way there, one to draw. The last is for a screen that falls behind. */
  static constexpr std::size_t most = 4;
  std::unique_ptr<Egl> egl_;
  Show show_;
  int width_ = 0, height_ = 0;
  /** The least recently shown comes first. */
  std::vector<Buffer> buffers_;
  bool usable_ = false;

  LayerSurface(std::unique_ptr<Egl> egl, Show show) : egl_(std::move(egl)), show_(std::move(show)) {}
  [[nodiscard]] Buffer create() const;
  void release();
  void drop(const Buffer &buffer) const;
  [[nodiscard]] bool finish() const;
};
} // namespace lc::compositor
