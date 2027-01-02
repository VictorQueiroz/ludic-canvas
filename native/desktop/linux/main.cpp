// The Linux host: windows, input, text fields and accessibility from GTK 4, and pictures from the compositor
// through the system's OpenGL ES.
//
//   ludic-desktop                     runs app.hbc beside the program
//   ludic-desktop <bundle> [--test]   another application, with functions for its tests
#include "desktop/desktop.hpp"
#include "window.hpp"

#include <iostream>

namespace {
using namespace lc::desktop;

class GtkDesktop final : public Desktop {
public:
  GtkDesktop() : loop_(g_main_loop_new(nullptr, FALSE)) {}
  GtkDesktop(const GtkDesktop &) = delete;
  GtkDesktop &operator=(const GtkDesktop &) = delete;
  ~GtkDesktop() override { g_main_loop_unref(loop_); }

  Bitmap decode(const std::string &bytes) override {
    GBytes *const source = g_bytes_new(bytes.data(), bytes.size());
    GError *error = nullptr;
    const Owned<GdkTexture> texture(gdk_texture_new_from_bytes(source, &error));
    g_bytes_unref(source);
    if (!texture) {
      const std::string reason = error == nullptr ? "unknown format" : error->message;
      g_clear_error(&error);
      throw std::runtime_error("Cannot decode image: " + reason);
    }
    Bitmap result{.width = gdk_texture_get_width(texture.get()),
                  .height = gdk_texture_get_height(texture.get()),
                  .pixels = {}};
    if (result.width > 8192 || result.height > 8192)
      throw std::runtime_error("Image exceeds 8192 pixels");
    const auto row = static_cast<std::size_t>(result.width) * 4;
    result.pixels.resize(row * static_cast<std::size_t>(result.height));
    GdkTextureDownloader *const downloader = gdk_texture_downloader_new(texture.get());
    gdk_texture_downloader_set_format(downloader, GDK_MEMORY_R8G8B8A8_PREMULTIPLIED);
    gdk_texture_downloader_download_into(downloader, result.pixels.data(), row);
    gdk_texture_downloader_free(downloader);
    return result;
  }
  [[nodiscard]] std::pair<std::string, std::string> graphics() const override {
    return {"libEGL.so.1", "libGLESv2.so.2"};
  }
  void schedule(std::chrono::milliseconds time, std::function<void()> work) override {
    g_timeout_add_full(G_PRIORITY_DEFAULT, static_cast<guint>(time.count()), perform, keep(std::move(work)), discard);
  }
  void run() override { g_main_loop_run(loop_); }
  void stop() override { g_main_loop_quit(loop_); }

protected:
  void queue(std::function<void()> work) override {
    // Sources with the same priority run in the order in which they came.
    g_idle_add_full(G_PRIORITY_DEFAULT, perform, keep(std::move(work)), discard);
  }
  std::unique_ptr<Window> make(const Window::Options &options) override {
    return std::make_unique<GtkHostWindow>(options);
  }
  void awaitRefresh(std::uint32_t id, std::weak_ptr<lc::compositor::PictureRoot> /*root*/) override {
    // GTK only answers on the main thread.
    with(id, [](Window &window) {
      if (auto *const host = dynamic_cast<GtkHostWindow *>(&window))
        host->awaitRefresh();
    });
  }

private:
  using Work = std::function<void()>;
  GMainLoop *loop_;

  static gpointer keep(Work work) { return std::make_unique<Work>(std::move(work)).release(); }
  static void discard(gpointer work) { const std::unique_ptr<Work> owned(static_cast<Work *>(work)); }
  static gboolean perform(gpointer work) {
    (*static_cast<Work *>(work))();
    return G_SOURCE_REMOVE;
  }
};
} // namespace

int main(int argc, char **argv) try {
  if (gtk_init_check() == FALSE) {
    std::cerr << "GTK cannot open a display\n";
    return 1;
  }
  const std::vector<std::string> arguments(argv + 1, argv + argc);
  GtkDesktop desktop;
  return run(desktop, std::filesystem::read_symlink("/proc/self/exe"), arguments);
} catch (const std::exception &error) {
  std::cerr << error.what() << '\n';
  return 1;
}
