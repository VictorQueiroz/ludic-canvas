// An OpenGL ES 3 context without a window, from any EGL library: ANGLE or Mesa. For tests and captures.
#pragma once

#include "painter.hpp"

#include <functional>
#include <string>

namespace lc::compositor {
class Offscreen final : public Surface {
public:
  /** Receives each picture: RGBA rows from the top, premultiplied. */
  using Capture = std::function<void(int width, int height, std::vector<std::uint8_t> &&pixels)>;

  /** Makes a context and its surface current on this thread. Null, with a line on stderr, if it cannot.
   * `gles` may name the same library as `egl`. */
  static std::unique_ptr<Offscreen> open(const std::string &egl, const std::string &gles, Capture capture);
  ~Offscreen() override;
  Offscreen(const Offscreen &) = delete;
  Offscreen &operator=(const Offscreen &) = delete;
  void resize(int width, int height) override;
  bool present() override;
  /** The address of an OpenGL ES function, or null. */
  [[nodiscard]] void *find(const char *name) const;
  /** The library's name for what draws. */
  [[nodiscard]] std::string renderer() const;

private:
  using Name = void *;
  void *egl_ = nullptr, *gles_ = nullptr, *device_ = nullptr;
  Name display_ = nullptr, config_ = nullptr, context_ = nullptr, surface_ = nullptr;
  bool ownDisplay_ = false;
  int width_ = 0, height_ = 0;
  Capture capture_;

  Offscreen() = default;
  [[nodiscard]] bool start();
  void stop();
  template <class Function> Function *entry(const std::string &name) const;
};
} // namespace lc::compositor
