// The compositor as a WebAssembly module: one instance for each surface, in the thread that owns its WebGL 2
// context. tests/compositor/webgl.ts supplies the imports. Phase 2 replaces the recording with messages from
// another thread.
#include "painter.hpp"
#include "recording.hpp"

#define LC_GL_IMPORT(result, name, parameters)                                                               \
  extern "C" __attribute__((import_module("gl"), import_name(#name))) result lc_gl_##name parameters;
// NOLINTBEGIN(bugprone-macro-parentheses): a declaration cannot have them.
LC_GL_FUNCTIONS(LC_GL_IMPORT)
// NOLINTEND(bugprone-macro-parentheses)
#undef LC_GL_IMPORT
extern "C" __attribute__((import_module("surface"), import_name("resize"))) void lc_surface_resize(int width, int height);
extern "C" __attribute__((import_module("surface"), import_name("present"))) int lc_surface_present();

namespace {
using namespace lc::compositor;

gl::Functions imports() {
  gl::Functions functions;
#define LC_GL_ASSIGN(result, name, parameters) functions.name = lc_gl_##name;
  LC_GL_FUNCTIONS(LC_GL_ASSIGN)
#undef LC_GL_ASSIGN
  return functions;
}

struct Canvas final : Surface {
  void resize(int width, int height) override { lc_surface_resize(width, height); }
  bool present() override { return lc_surface_present() != 0; }
};

struct Module {
  std::vector<float> words;
  std::unique_ptr<Compositor> compositor;
};
Module &module() {
  static Module instance;
  return instance;
}
} // namespace

extern "C" {
/** Creates the painter's resources. The context must be ready. */
__attribute__((export_name("lc_open"))) bool lc_open() {
  auto painter = GlPainter::create(std::make_unique<Canvas>(), imports());
  const bool usable = painter != nullptr;
  module().compositor = std::make_unique<Compositor>(std::move(painter));
  return usable;
}
/** Where to write a recording of this many floats. */
__attribute__((export_name("lc_words"))) float *lc_words(std::uint32_t count) {
  module().words.resize(count);
  return module().words.data();
}
__attribute__((export_name("lc_play"))) bool lc_play() {
  return module().compositor && play(module().words, *module().compositor);
}
/** Frees every resource. */
__attribute__((export_name("lc_close"))) void lc_close() { module() = {}; }
}
