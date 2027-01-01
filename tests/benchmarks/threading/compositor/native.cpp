// The compositor on its own thread in a native process, drawing through OpenGL ES.
//
//   compositor <folder> <EGL library> [GLES library]
//
// The folder holds what a browser run recorded: the committed frame, its motion, the atlas and the
// shaders. This draws the same moments offscreen for comparison. Then it keeps an animation going
// while the main thread is busy, with input that goes straight to the drawing thread.
#include "compositor.hpp"
#include "gl.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <exception>
#include <fstream>
#include <iterator>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace {
using ludic::compositor::Compositor;
using ludic::compositor::Property;
using Clock = std::chrono::steady_clock;
using std::chrono::milliseconds;

double now() { return std::chrono::duration<double, std::milli>(Clock::now().time_since_epoch()).count(); }

#ifdef _WIN32
void *load(const char *path) { return reinterpret_cast<void *>(LoadLibraryA(path)); }
void *find(void *library, const char *name) {
  return reinterpret_cast<void *>(GetProcAddress(static_cast<HMODULE>(library), name));
}
#else
void *load(const char *path) { return dlopen(path, RTLD_NOW); }
void *find(void *library, const char *name) { return dlsym(library, name); }
#endif

/** What only this harness calls. */
struct Harness {
  void (*genTextures)(int, unsigned *) = nullptr;
  void (*texImage2D)(unsigned, int, int, int, int, int, unsigned, unsigned, const void *) = nullptr;
  void (*texParameteri)(unsigned, unsigned, int) = nullptr;
  void (*readPixels)(int, int, int, int, unsigned, unsigned, void *) = nullptr;
  void (*finish)() = nullptr;
  const char *(*getString)(unsigned) = nullptr;
};

/** An offscreen surface and its context. One thread at a time may use it. */
class Surface {
public:
  Harness gles;

  Surface(const char *eglPath, const char *glesPath, int width, int height)
      : egl_(load(eglPath)), library_(load(glesPath)) {
    if (egl_ == nullptr || library_ == nullptr)
      throw std::runtime_error("Graphics library not found");
    makeCurrent_ = entry<int(void *, void *, void *, void *)>("MakeCurrent");
    terminate_ = entry<int(void *)>("Terminate");
    const auto initialize = entry<int(void *, int *, int *)>("Initialize");
    const auto getPlatformDisplay =
        entry<void *(unsigned, void *, const std::intptr_t *)>("GetPlatformDisplay");
    // ANGLE where the library is ANGLE, otherwise Mesa without a window system.
    for (const unsigned platform : {0x3202U, 0x31DDU}) {
      display_ = getPlatformDisplay(platform, nullptr, nullptr);
      if (display_ != nullptr && initialize(display_, nullptr, nullptr) != 0)
        break;
      display_ = nullptr;
    }
    constexpr int none = 0x3038;
    // 8-bit RGBA pbuffers for GLES 3.
    const std::array attributes{0x3033, 1, 0x3040, 0x40, 0x3024, 8, 0x3023, 8, 0x3022, 8, 0x3021, 8, none};
    void *config = nullptr;
    int count = 0;
    if (display_ == nullptr || entry<int(void *, const int *, void **, int, int *)>("ChooseConfig")(
                                   display_, attributes.data(), &config, 1, &count) == 0 ||
        count == 0)
      throw std::runtime_error("No offscreen GLES 3 configuration");
    const std::array size{0x3057, width, 0x3056, height, none};
    surface_ = entry<void *(void *, void *, const int *)>("CreatePbufferSurface")(display_, config, size.data());
    const std::array version{0x3098, 3, none};
    context_ = entry<void *(void *, void *, void *, const int *)>("CreateContext")(display_, config, nullptr,
                                                                                 version.data());
    attach();
#define LUDIC_GL_LOAD(result, name, parameters) resolve(gl::name, "gl" #name);
    LUDIC_GL(LUDIC_GL_LOAD)
#undef LUDIC_GL_LOAD
    resolve(gles.genTextures, "glGenTextures");
    resolve(gles.texImage2D, "glTexImage2D");
    resolve(gles.texParameteri, "glTexParameteri");
    resolve(gles.readPixels, "glReadPixels");
    resolve(gles.finish, "glFinish");
    resolve(gles.getString, "glGetString");
  }
  Surface(const Surface &) = delete;
  Surface &operator=(const Surface &) = delete;
  /** Without this, ANGLE's own threads can keep a Windows process from ending. */
  ~Surface() {
    detach();
    terminate_(display_);
  }
  void attach() {
    if (makeCurrent_(display_, surface_, surface_, context_) == 0)
      throw std::runtime_error("Context unavailable");
  }
  void detach() { makeCurrent_(display_, nullptr, nullptr, nullptr); }

private:
  void *egl_, *library_;
  void *display_ = nullptr, *surface_ = nullptr, *context_ = nullptr;
  int (*makeCurrent_)(void *, void *, void *, void *) = nullptr;
  int (*terminate_)(void *) = nullptr;

  /** ANGLE inside another product may export its entry points with a prefix, or from its other library. */
  template <typename Function> Function *entry(const std::string &name) {
    void *found = nullptr;
    for (void *library : {egl_, library_})
      for (const auto *prefix : {"egl", "EGL_"})
        if (found == nullptr)
          found = find(library, (prefix + name).c_str());
    if (found == nullptr)
      throw std::runtime_error("Missing EGL function " + name);
    return reinterpret_cast<Function *>(found);
  }
  template <typename Function> void resolve(Function &function, const char *name) {
    void *found = entry<void *(const char *)>("GetProcAddress")(name);
    if (found == nullptr)
      found = find(library_, name);
    if (found == nullptr)
      throw std::runtime_error(std::string("Missing GLES function ") + name);
    function = reinterpret_cast<Function>(found);
  }
};

std::vector<char> read(const std::string &path) {
  std::ifstream file(path, std::ios::binary);
  if (!file)
    throw std::runtime_error("Cannot read " + path);
  return {std::istreambuf_iterator<char>(file), {}};
}

/** One recorded change: `spring layer property from target response damping`, `fling layer velocity delay`
 * and so on. */
struct Step {
  std::string kind;
  std::array<double, 6> values{};
};
struct Scene {
  std::vector<float> commands;
  std::vector<Step> steps;
  int width = 0, height = 0;
  std::vector<double> moments;
  std::uint32_t list = 0;

  explicit Scene(const std::string &folder) {
    const auto bytes = read(folder + "/frame.bin");
    commands.resize(bytes.size() / sizeof(float));
    std::ranges::copy(bytes, reinterpret_cast<char *>(commands.data()));
    std::ifstream script(folder + "/script.txt");
    for (Step step; script >> step.kind;) {
      const std::size_t count = step.kind == "spring" ? 6 : step.kind == "fling" ? 3 : step.kind == "moment" ? 1 : 2;
      for (std::size_t index = 0; index < count; index++)
        script >> step.values.at(index);
      const auto &[first, second, third, fourth, fifth, sixth] = step.values;
      if (step.kind == "size") {
        width = static_cast<int>(first);
        height = static_cast<int>(second);
      } else if (step.kind == "moment")
        moments.push_back(first);
      else
        steps.push_back(step);
      if (step.kind == "region")
        list = static_cast<std::uint32_t>(first);
    }
  }
  void play(Compositor &compositor, double at) const {
    for (const auto &[kind, values] : steps) {
      const auto layer = static_cast<std::uint32_t>(values[0]);
      if (kind == "region")
        compositor.scrollable(layer, values[1]);
      else if (kind == "fling")
        compositor.fling(layer, values[1], at + values[2]);
      else
        compositor.animate(layer, static_cast<Property>(values[1]), values[2], values[3], values[4], values[5], at);
    }
  }
};

double quantile(std::vector<double> values, double q) {
  if (values.empty())
    return 0;
  std::ranges::sort(values);
  return values[std::min(values.size() - 1, static_cast<std::size_t>(static_cast<double>(values.size()) * q))];
}

void spin(milliseconds length) {
  const auto end = Clock::now() + length;
  while (Clock::now() < end) {
  }
}

/** Events for the drawing thread. The main thread is not involved. */
class Inbox {
public:
  struct Scroll {
    double delta, at;
  };
  void push(Scroll scroll) {
    const std::scoped_lock lock(mutex_);
    waiting_.push_back(scroll);
  }
  std::vector<Scroll> take() {
    const std::scoped_lock lock(mutex_);
    return std::exchange(waiting_, {});
  }

private:
  std::mutex mutex_;
  std::vector<Scroll> waiting_;
};

void measure(Surface &surface, Compositor &compositor, const Scene &scene, unsigned atlas) {
  // Three seconds at 60 frames per second. A software renderer that needs longer stops at the limit.
  constexpr int frames = 180;
  constexpr double limit = 4000;
  int drawn = 0;
  std::vector<double> gaps, costs, delays;
  std::atomic<bool> running = true;
  Inbox inbox;
  std::exception_ptr failure;
  scene.play(compositor, now());
  surface.detach();
  std::jthread drawing([&] {
    try {
      surface.attach();
      auto deadline = Clock::now();
      const double begin = now();
      double previous = 0;
      for (; drawn < frames && now() - begin < limit; drawn++) {
        deadline += std::chrono::microseconds(16667);
        std::this_thread::sleep_until(deadline);
        const double start = now();
        const auto scrolls = inbox.take();
        for (const auto &[delta, at] : scrolls)
          compositor.scrollBy(scene.list, delta, start);
        compositor.advance(start);
        compositor.draw(scene.width, scene.height, atlas);
        costs.push_back(now() - start);
        surface.gles.finish();
        const double done = now();
        for (const auto &scroll : scrolls)
          delays.push_back(done - scroll.at);
        if (previous != 0)
          gaps.push_back(done - previous);
        previous = done;
      }
      surface.detach();
    } catch (...) {
      failure = std::current_exception();
    }
    running = false;
  });
  std::jthread input([&] {
    std::this_thread::sleep_for(milliseconds(1500));
    while (running) {
      inbox.push({.delta = 12, .at = now()});
      std::this_thread::sleep_for(milliseconds(8));
    }
  });
  // The main thread is busy for 40 of every 100 ms, then for a whole second.
  for (int turn = 0; turn < 10; turn++) {
    spin(milliseconds(40));
    std::this_thread::sleep_for(milliseconds(60));
  }
  spin(milliseconds(1000));
  drawing.join();
  input.join();
  if (failure)
    std::rethrow_exception(failure);
  surface.attach();
  std::printf(R"("frames":%d,"gapP50":%.2f,"gapP95":%.2f,"gapMax":%.2f,"drawP50":%.3f,"drawP95":%.3f,)", drawn,
              quantile(gaps, 0.5), quantile(gaps, 0.95), quantile(gaps, 1), quantile(costs, 0.5),
              quantile(costs, 0.95));
  std::printf(R"("inputs":%zu,"inputToDrawnP50":%.2f,"inputToDrawnP95":%.2f)", delays.size(), quantile(delays, 0.5),
              quantile(delays, 0.95));
}

void run(const std::string &folder, const char *egl, const char *gles) {
  const Scene scene(folder);
  Surface surface(egl, gles, scene.width, scene.height);
  const auto vertex = read(folder + "/vertex.glsl"), fragment = read(folder + "/fragment.glsl");
  Compositor compositor;
  if (!compositor.initialize(vertex, fragment))
    throw std::runtime_error("Shaders did not link");
  constexpr int linear = 0x2601, clamp = 0x812F, atlasSize = 512;
  constexpr unsigned rgba = 0x1908, unsignedByte = 0x1401, rendererName = 0x1F01;
  const auto pixels = read(folder + "/atlas.rgba");
  unsigned atlas = 0;
  surface.gles.genTextures(1, &atlas);
  gl::BindTexture(gl::texture2d, atlas);
  surface.gles.texImage2D(gl::texture2d, 0, rgba, atlasSize, atlasSize, 0, rgba, unsignedByte, pixels.data());
  for (const auto &[name, value] : {std::pair{0x2800U, linear}, {0x2801U, linear}, {0x2802U, clamp}, {0x2803U, clamp}})
    surface.gles.texParameteri(gl::texture2d, name, value);
  if (!compositor.commit(scene.commands))
    throw std::runtime_error("Frame refused");

  scene.play(compositor, 0);
  std::vector<char> image(static_cast<std::size_t>(scene.width) * static_cast<std::size_t>(scene.height) * 4);
  for (std::size_t index = 0; index < scene.moments.size(); index++) {
    compositor.advance(scene.moments[index]);
    compositor.draw(scene.width, scene.height, atlas);
    surface.gles.readPixels(0, 0, scene.width, scene.height, rgba, unsignedByte, image.data());
    std::ofstream(folder + "/native-" + std::to_string(index) + ".rgba", std::ios::binary)
        .write(image.data(), static_cast<std::streamsize>(image.size()));
  }
  std::printf(R"({"renderer":"%s",)", surface.gles.getString(rendererName));
  Compositor fresh;
  if (!fresh.initialize(vertex, fragment) || !fresh.commit(scene.commands))
    throw std::runtime_error("Second instance refused");
  measure(surface, fresh, scene, atlas);
  std::printf("}\n");
  std::fflush(stdout);
}

/** A fling comes to rest inside the range from anywhere, its two ends and beyond them included. */
void checkScrollEnds() {
  constexpr double limit = 100;
  for (const double from : {0.0, 50.0, limit})
    for (const double velocity : {-1000.0, 0.0, 1000.0})
      for (const double again : {0.0, 30.0}) {
        Compositor compositor;
        compositor.scrollable(1, limit);
        compositor.scrollBy(1, from, 0);
        compositor.fling(1, velocity, 0);
        compositor.advance(again);
        compositor.fling(1, velocity, again);
        compositor.advance(10'000);
        const double at = -compositor.presented(1, Property::translateY);
        if (at < -0.01 || at > limit + 0.01)
          throw std::runtime_error("A fling came to rest outside the scroll range");
      }
}
} // namespace

int main(int count, char **arguments) {
  const std::span given(arguments, static_cast<std::size_t>(count));
  if (given.size() < 3) {
    std::fputs("Usage: compositor <folder> <EGL library> [GLES library]\n", stderr);
    return 2;
  }
  try {
    checkScrollEnds();
    run(given[1], given[2], given.back());
    return 0;
  } catch (const std::exception &error) {
    std::fprintf(stderr, "%s\n", error.what());
    return 1;
  }
}
