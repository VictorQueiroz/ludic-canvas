// Draws a recording without a window and writes every picture, one after the other, as RGBA rows from the top.
//
//   capture <recording> <output> <EGL library> [OpenGL ES library]
#include "offscreen.hpp"
#include "recording.hpp"

#include <bit>
#include <cstdio>
#include <span>

namespace {
using namespace lc::compositor;
struct Close {
  void operator()(std::FILE *file) const { std::ignore = std::fclose(file); }
};
using File = std::unique_ptr<std::FILE, Close>;

std::vector<float> read(const char *path) {
  const File file(std::fopen(path, "rb"));
  std::vector<float> words;
  std::array<std::byte, sizeof(float)> word{};
  while (file && std::fread(word.data(), word.size(), 1, file.get()) == 1)
    words.push_back(std::bit_cast<float>(word));
  return words;
}

bool draw(const std::vector<float> &recording, std::FILE *output, const std::string &egl, const std::string &gles) {
  bool written = true;
  auto surface = Offscreen::open(egl, gles, [&](int, int, const std::vector<std::uint8_t> &pixels) {
    written = written && std::fwrite(pixels.data(), 1, pixels.size(), output) == pixels.size();
  });
  gl::Functions functions;
  if (!surface || !gl::load(functions, [&](const char *name) { return surface->find(name); }))
    return false;
  std::printf("%s\n", surface->renderer().c_str());
  Compositor compositor(GlPainter::create(std::move(surface), functions));
  return play(recording, compositor) && written;
}
} // namespace

int main(int count, char **arguments) {
  const std::span given(arguments, static_cast<std::size_t>(count));
  if (given.size() < 4) {
    std::fputs("Usage: capture <recording> <output> <EGL library> [OpenGL ES library]\n", stderr);
    return 2;
  }
  const auto recording = read(given[1]);
  const File output(std::fopen(given[2], "wb"));
  if (!recording.empty() && output && draw(recording, output.get(), given[3], given.back()))
    return 0;
  std::fputs("The recording could not be drawn.\n", stderr);
  return 1;
}
