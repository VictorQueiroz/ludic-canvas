#include "offscreen.hpp"

#include <algorithm>
#include <array>
#include <cstdio>
#include <utility>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace lc::compositor {
namespace {
#ifdef _WIN32
/** ANGLE has a display for each device context, which must be a window's. This one is never shown. */
void *openDevice() {
  return GetDC(CreateWindowExA(0, "STATIC", "", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr, nullptr, nullptr));
}
void closeDevice(void *device) {
  const auto context = static_cast<HDC>(device);
  const HWND window = WindowFromDC(context);
  ReleaseDC(window, context);
  DestroyWindow(window);
}
constexpr bool deviceForEach = true;
// The other libraries of ANGLE lie beside the one named, not beside this program.
void *load(const std::string &path) {
  return reinterpret_cast<void *>(LoadLibraryExA(path.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH));
}
void *symbol(void *library, const std::string &name) {
  return reinterpret_cast<void *>(GetProcAddress(static_cast<HMODULE>(library), name.c_str()));
}
#else
void *openDevice() { return nullptr; }
void closeDevice(void * /*device*/) {}
constexpr bool deviceForEach = false;
void *load(const std::string &path) { return dlopen(path.c_str(), RTLD_NOW); }
void *symbol(void *library, const std::string &name) { return dlsym(library, name.c_str()); }
#endif

// From egl.h and its extensions.
constexpr int none = 0x3038, heightAttribute = 0x3056, widthAttribute = 0x3057, majorVersion = 0x3098;
constexpr unsigned angle = 0x3202, angleDisplayKey = 0x34DC, surfaceless = 0x31DD;
} // namespace

template <class Function> Function *Offscreen::entry(const std::string &name) const {
  // ANGLE inside another product may use a prefix, or keep these in its other library.
  for (void *library : {egl_, gles_})
    for (const char *prefix : {"egl", "EGL_"})
      if (void *found = symbol(library, prefix + name); found != nullptr)
        return reinterpret_cast<Function *>(found);
  // Extensions and newer functions need not be exported.
  if (void *get = symbol(egl_, "eglGetProcAddress"); get != nullptr)
    return reinterpret_cast<Function *>(reinterpret_cast<void *(*)(const char *)>(get)(("egl" + name).c_str()));
  return nullptr;
}

std::unique_ptr<Offscreen> Offscreen::open(const std::string &egl, const std::string &gles, Capture capture) {
  std::unique_ptr<Offscreen> result(new Offscreen());
  result->capture_ = std::move(capture);
  result->egl_ = load(egl);
  result->gles_ = load(gles);
  if (result->egl_ == nullptr || result->gles_ == nullptr) {
    std::fprintf(stderr, "Cannot load %s and %s\n", egl.c_str(), gles.c_str());
    return {};
  }
  if (!result->start()) {
    std::fprintf(stderr, "%s has no offscreen OpenGL ES 3 context\n", egl.c_str());
    return {};
  }
  return result;
}

bool Offscreen::start() {
  const auto getDisplay = entry<void *(unsigned, void *, const std::intptr_t *)>("GetPlatformDisplay");
  const auto initialize = entry<int(void *, int *, int *)>("Initialize");
  const auto choose = entry<int(void *, const int *, void **, int, int *)>("ChooseConfig");
  const auto create = entry<void *(void *, void *, void *, const int *)>("CreateContext");
  const auto error = entry<int()>("GetError");
  if (error == nullptr || getDisplay == nullptr || initialize == nullptr || choose == nullptr || create == nullptr) {
    std::fputs("The EGL library lacks functions of version 1.5\n", stderr);
    return false;
  }
  // ANGLE where the library is ANGLE, otherwise Mesa without a window system. With ANGLE, every surface
  // needs a display of its own. Two threads that draw through one read wrong pixels with Direct3D. With
  // Metal they also wait for each other's commands forever. Older copies do not
  // know the key. On Windows the device context tells the displays apart instead. On macOS there is no
  // other way, so the context does not open.
  device_ = openDevice();
  const std::array<std::intptr_t, 3> key{angleDisplayKey, reinterpret_cast<std::intptr_t>(this), none};
  for (const unsigned platform : {angle, surfaceless}) {
    ownDisplay_ = platform == angle;
    display_ = ownDisplay_ ? getDisplay(platform, device_, deviceForEach ? nullptr : key.data())
                           : getDisplay(platform, nullptr, nullptr);
    if (display_ != nullptr && initialize(display_, nullptr, nullptr) != 0)
      break;
    display_ = nullptr;
  }
  if (display_ == nullptr) {
    std::fprintf(stderr, "No EGL display starts, error 0x%x\n", error());
    return false;
  }
  // Off-screen buffers with 8 bits each of red, green, blue and alpha, for OpenGL ES 3.
  constexpr std::array wanted{0x3033, 1, 0x3040, 0x40, 0x3024, 8, 0x3023, 8, 0x3022, 8, 0x3021, 8, none};
  int count = 0;
  if (choose(display_, wanted.data(), &config_, 1, &count) == 0 || count == 0) {
    std::fprintf(stderr, "No EGL configuration fits, error 0x%x\n", error());
    return false;
  }
  constexpr std::array version{majorVersion, 3, none};
  context_ = create(display_, config_, nullptr, version.data());
  if (context_ != nullptr)
    resize(1, 1);
  if (surface_ == nullptr)
    std::fprintf(stderr, "No EGL context or surface, error 0x%x\n", error());
  return surface_ != nullptr;
}

Offscreen::~Offscreen() {
  stop();
  closeDevice(device_);
}

void Offscreen::stop() {
  if (display_ == nullptr)
    return;
  entry<int(void *, void *, void *, void *)>("MakeCurrent")(display_, nullptr, nullptr, nullptr);
  const auto destroySurface = entry<int(void *, void *)>("DestroySurface");
  const auto destroyContext = entry<int(void *, void *)>("DestroyContext");
  if (surface_ != nullptr)
    destroySurface(display_, surface_);
  if (context_ != nullptr)
    destroyContext(display_, context_);
  // Any other display belongs to the whole process, and other surfaces may use it.
  if (ownDisplay_)
    entry<int(void *)>("Terminate")(display_);
}

void Offscreen::resize(int width, int height) {
  if (width == width_ && height == height_)
    return;
  width_ = width;
  height_ = height;
  const auto current = entry<int(void *, void *, void *, void *)>("MakeCurrent");
  const auto create = entry<void *(void *, void *, const int *)>("CreatePbufferSurface");
  const auto destroy = entry<int(void *, void *)>("DestroySurface");
  const std::array size{widthAttribute, width, heightAttribute, height, none};
  void *next = create(display_, config_, size.data());
  const bool usable = next != nullptr && current(display_, next, next, context_) != 0;
  if (surface_ != nullptr)
    destroy(display_, surface_);
  surface_ = usable ? next : nullptr;
}

void *Offscreen::find(const char *name) const {
  if (const auto get = entry<void *(const char *)>("GetProcAddress"); get != nullptr)
    if (void *found = get(name); found != nullptr)
      return found;
  return symbol(gles_, name);
}

std::string Offscreen::renderer() const {
  constexpr unsigned rendererName = 0x1F01;
  const auto get = reinterpret_cast<const char *(*)(unsigned)>(find("glGetString"));
  const char *name = get == nullptr ? nullptr : get(rendererName);
  return name == nullptr ? "" : name;
}

bool Offscreen::present() {
  const auto read =
      reinterpret_cast<void (*)(int, int, int, int, unsigned, unsigned, void *)>(find("glReadPixels"));
  const auto error = reinterpret_cast<unsigned (*)()>(find("glGetError"));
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
