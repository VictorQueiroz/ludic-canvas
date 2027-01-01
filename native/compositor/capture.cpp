// Draws a recording without a window and writes every picture, one after the other, as RGBA rows from the top.
//
//   capture <recording> <output> <EGL library> [OpenGL ES library]
//
// A recording is a list of messages. Each is three 32-bit counts, then that many 64-bit fields, 32-bit commands
// and bytes of pixels. tests/compositor/recording.ts writes it.
#include "offscreen.hpp"
#include "wire.hpp"

#include <algorithm>
#include <cstdio>
#include <span>

namespace {
using namespace lc::compositor;
struct Close {
  void operator()(std::FILE *file) const { std::ignore = std::fclose(file); }
};
using File = std::unique_ptr<std::FILE, Close>;

template <class Item> bool read(std::FILE *file, std::vector<Item> &items, std::size_t count) {
  // A wrong count would otherwise ask for more memory than there is.
  constexpr std::size_t most = 1U << 24U;
  if (count > most)
    return false;
  items.resize(count);
  return std::fread(items.data(), sizeof(Item), count, file) == count;
}

/** False if the recording is malformed, a commit is refused or the context fails. */
bool play(std::FILE *recording, Compositor &compositor) {
  std::array<std::uint32_t, 3> counts{};
  std::size_t messages = 0;
  for (; std::fread(counts.data(), sizeof(counts), 1, recording) == 1; messages++) {
    Packet packet;
    if (!read(recording, packet.fields, counts[0]) || !read(recording, packet.commands, counts[1]) ||
        !read(recording, packet.pixels, counts[2]))
      return false;
    auto message = decode(std::move(packet));
    if (!message)
      return false;
    compositor.receive(std::move(*message));
    if (std::ranges::any_of(compositor.drain(), [](const Result &result) {
          return std::holds_alternative<Refused>(result) || std::holds_alternative<Failed>(result);
        }))
      return false;
  }
  return messages > 0;
}

bool draw(std::FILE *recording, std::FILE *output, const std::string &egl, const std::string &gles) {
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
  const File recording(std::fopen(given[1], "rb"));
  const File output(std::fopen(given[2], "wb"));
  if (recording && output && draw(recording.get(), output.get(), given[3], given.back()))
    return 0;
  std::fputs("The recording could not be drawn.\n", stderr);
  return 1;
}
