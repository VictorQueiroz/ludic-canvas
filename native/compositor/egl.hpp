// An OpenGL ES 3 context from any EGL library: ANGLE or Mesa. Each has a display of its own where ANGLE allows it.
#pragma once

#include <array>
#include <cstdint>
#include <memory>
#include <string>

namespace lc::compositor {
class Egl {
public:
  /** What a surface is called inside EGL. */
  using Name = void *;

  /** Loads the library and creates a context. Null, with a line on stderr, if it cannot. `gles` may name the
   * same library as `egl`. The context is not current yet. */
  static std::unique_ptr<Egl> open(const std::string &egl, const std::string &gles);
  ~Egl();
  Egl(const Egl &) = delete;
  Egl &operator=(const Egl &) = delete;

  /** A surface without a window. Null if it cannot be made. */
  [[nodiscard]] Name pixels(int width, int height) const;
  /** Draws to a surface from now on, on this thread. */
  [[nodiscard]] bool use(Name surface) const;
  void destroy(Name surface) const;
  /** The address of an OpenGL ES function, or null. */
  [[nodiscard]] void *find(const char *name) const;
  /** An EGL function, named without its prefix, or null. */
  template <class Function> [[nodiscard]] Function *entry(const std::string &name) const {
    return reinterpret_cast<Function *>(address(name));
  }
  /** The library's name for what draws. */
  [[nodiscard]] std::string renderer() const;
  [[nodiscard]] Name display() const { return display_; }
  [[nodiscard]] Name config() const { return config_; }

  // From egl.h.
  static constexpr int none = 0x3038, heightAttribute = 0x3056, widthAttribute = 0x3057;

private:
  void *egl_ = nullptr, *gles_ = nullptr, *device_ = nullptr;
  Name display_ = nullptr, config_ = nullptr, context_ = nullptr;
  bool ownDisplay_ = false;

  Egl() = default;
  [[nodiscard]] bool start();
  [[nodiscard]] void *address(const std::string &name) const;
};
} // namespace lc::compositor
