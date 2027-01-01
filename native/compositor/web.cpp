// The compositor as a WebAssembly module: one instance for each surface, in the thread that owns its WebGL 2
// context. src/browser/compositor/module.ts supplies the imports and calls the exports.
#include "painter.hpp"
#include "wire.hpp"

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
  /** The message that is being written. */
  Packet packet;
  /** The results that are being read. */
  std::vector<double> results;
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
// The caller reserves the parts of a message, writes them, and has them received. Every pointer is valid until
// the next call.
__attribute__((export_name("lc_fields"))) double *lc_fields(std::uint32_t count) {
  module().packet.fields.resize(count);
  return module().packet.fields.data();
}
__attribute__((export_name("lc_commands"))) float *lc_commands(std::uint32_t count) {
  module().packet.commands.resize(count);
  return module().packet.commands.data();
}
__attribute__((export_name("lc_pixels"))) std::uint8_t *lc_pixels(std::uint32_t count) {
  module().packet.pixels.resize(count);
  return module().packet.pixels.data();
}
/** False if the message is malformed. Nothing has then happened. */
__attribute__((export_name("lc_receive"))) bool lc_receive() {
  auto message = decode(std::exchange(module().packet, {}));
  if (!message || !module().compositor)
    return false;
  module().compositor->receive(std::move(*message));
  return true;
}
/** Takes the results since the last call, and returns how many numbers they are. */
__attribute__((export_name("lc_drain"))) std::uint32_t lc_drain() {
  module().results.clear();
  if (module().compositor)
    encode(module().compositor->drain(), module().results);
  return static_cast<std::uint32_t>(module().results.size());
}
__attribute__((export_name("lc_results"))) const double *lc_results() { return module().results.data(); }
/** Whether presenting again would show something else. */
__attribute__((export_name("lc_due"))) bool lc_due() { return module().compositor && module().compositor->due(); }
/** Frees every resource. */
__attribute__((export_name("lc_close"))) void lc_close() { module() = {}; }
}
