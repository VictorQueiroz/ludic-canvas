// Test oracle: read UTF-16 lines with explicit lengths, including embedded NUL.
#include <array>
#include <cstdint>
#include <cstdio>
#include <hb-ot.h>
#include <hb.h>

int main(int argc, char **argv) {
  if (argc != 2)
    return 1;
  auto *blob = hb_blob_create_from_file_or_fail(argv[1]);
  if (!blob)
    return 2;
  auto *face = hb_face_create(blob, 0);
  auto *font = hb_font_create(face);
  hb_ot_font_set_funcs(font);
  auto *buffer = hb_buffer_create();
  static std::array<std::uint16_t, 65536> text;
  std::uint32_t length = 0;
  while (std::fread(&length, 4, 1, stdin)) {
    if (length > text.size())
      return 3;
    if (std::fread(text.data(), 2, length, stdin) != length)
      return 4;
    const auto units = static_cast<int>(length);
    hb_buffer_reset(buffer);
    hb_buffer_add_utf16(buffer, text.data(), units, 0, units);
    hb_buffer_guess_segment_properties(buffer);
    hb_shape(font, buffer, nullptr, 0);
    unsigned count = 0;
    auto *info = hb_buffer_get_glyph_infos(buffer, &count);
    auto *pos = hb_buffer_get_glyph_positions(buffer, nullptr);
    std::fwrite(&count, 4, 1, stdout);
    for (unsigned i = 0; i < count; i++) {
      std::fwrite(&info[i].codepoint, 4, 1, stdout);
      std::fwrite(&info[i].cluster, 4, 1, stdout);
      std::fwrite(&pos[i].x_advance, 4, 1, stdout);
    }
  }
  hb_buffer_destroy(buffer);
  hb_font_destroy(font);
  hb_face_destroy(face);
  hb_blob_destroy(blob);
}
