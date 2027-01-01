#include "egl.hpp"

#include <cstdio>
#include <tuple>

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
constexpr int majorVersion = 0x3098;
constexpr unsigned angle = 0x3202, angleDisplayKey = 0x34DC, surfaceless = 0x31DD;
} // namespace

void *Egl::address(const std::string &name) const {
  // ANGLE inside another product may use a prefix, or keep these in its other library.
  for (void *library : {egl_, gles_})
    for (const char *prefix : {"egl", "EGL_"})
      if (void *found = symbol(library, prefix + name); found != nullptr)
        return found;
  // Extensions and newer functions need not be exported.
  if (void *get = symbol(egl_, "eglGetProcAddress"); get != nullptr)
    return reinterpret_cast<void *(*)(const char *)>(get)(("egl" + name).c_str());
  return nullptr;
}

std::unique_ptr<Egl> Egl::open(const std::string &egl, const std::string &gles) {
  std::unique_ptr<Egl> result(new Egl());
  result->egl_ = load(egl);
  result->gles_ = load(gles);
  if (result->egl_ == nullptr || result->gles_ == nullptr) {
    std::fprintf(stderr, "Cannot load %s and %s\n", egl.c_str(), gles.c_str());
    return {};
  }
  if (!result->start()) {
    std::fprintf(stderr, "%s has no OpenGL ES 3 context\n", egl.c_str());
    return {};
  }
  return result;
}

bool Egl::start() {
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
  if (context_ == nullptr)
    std::fprintf(stderr, "No EGL context, error 0x%x\n", error());
  return context_ != nullptr;
}

Egl::~Egl() {
  if (display_ != nullptr) {
    std::ignore = use(nullptr);
    if (context_ != nullptr)
      entry<int(void *, void *)>("DestroyContext")(display_, context_);
    // Any other display belongs to the whole process, and other surfaces may use it.
    if (ownDisplay_)
      entry<int(void *)>("Terminate")(display_);
  }
  closeDevice(device_);
}

Egl::Name Egl::pixels(int width, int height) const {
  const std::array size{widthAttribute, width, heightAttribute, height, none};
  return entry<void *(void *, void *, const int *)>("CreatePbufferSurface")(display_, config_, size.data());
}

bool Egl::use(Name surface) const {
  return entry<int(void *, void *, void *, void *)>("MakeCurrent")(display_, surface, surface,
                                                                  surface == nullptr ? nullptr : context_) != 0;
}

void Egl::destroy(Name surface) const {
  if (surface != nullptr)
    entry<int(void *, void *)>("DestroySurface")(display_, surface);
}

void *Egl::find(const char *name) const {
  if (const auto get = entry<void *(const char *)>("GetProcAddress"); get != nullptr)
    if (void *found = get(name); found != nullptr)
      return found;
  return symbol(gles_, name);
}

std::string Egl::renderer() const {
  constexpr unsigned rendererName = 0x1F01;
  const auto get = reinterpret_cast<const char *(*)(unsigned)>(find("glGetString"));
  const char *name = get == nullptr ? nullptr : get(rendererName);
  return name == nullptr ? "" : name;
}
} // namespace lc::compositor
