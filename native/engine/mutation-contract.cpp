#include "mutations.hpp"
#include "wire.hpp"

#include <array>
#include <cstring>

namespace {
using namespace lc::wire;
constexpr unsigned length = Batch::size + Record::size * 10 + 6;
using Sample = std::array<std::uint8_t, length>;
Sample fixture() {
  Sample bytes{};
  auto* p = bytes.data();
  Batch::write(p, version, length, 10);
  p += Batch::size;
  auto append = [&](unsigned kind, unsigned id, unsigned key, unsigned value, unsigned extra = 0) {
    Record::write(p, Record::size + extra, kind, id, key, value);
    p += Record::size;
  };
  append(Kind::Create, 1, Host::text, 0);
  append(Kind::Create, 2, Host::view, 0);
  append(Kind::Insert, 1, 0, 0);
  append(Kind::Insert, 2, 0, 0);
  append(Kind::Insert, 2, 0, 1);
  append(Kind::Text, 1, 0, Value::String, 6);
  for (const auto unit : {0x03bbU, 0xd83dU, 0xde00U}) {
    *p++ = static_cast<std::uint8_t>(unit);
    *p++ = static_cast<std::uint8_t>(unit >> 8);
  }
  append(Kind::Update, 1, 1, Value::String);
  append(Kind::Resource, 2, 2, 7);
  append(Kind::Update, 1, 3, Value::String);
  append(Kind::Update, 1, 3, Value::Clear);
  return bytes;
}
}  // namespace

int mutation_contract() {
  using lc::engine::Model;
  Model model;
  auto bytes = fixture();
  // Independent v1 pin. Never regenerate these words with the accessors.
  constexpr auto words = std::to_array<unsigned>({
      1, 218, 10, 20, 1, 1, 2, 0, 20, 1, 2, 1, 0, 20, 2, 1, 0, 0, 20, 2, 2, 0, 0,
      20, 2, 2, 0, 1, 26, 4, 1, 0, 1, 0xd83d03bb, 0x0014de00});
  if (bytes.size() != 218) return 37;
  for (unsigned i = 0; i < words.size() * 4; ++i)
    if (bytes[i] != ((words[i / 4] >> (8 * (i % 4))) & 255)) return 38;
  constexpr auto tail = std::to_array<unsigned>({20, 3, 1, 1, 1, 20, 6, 2, 2, 7, 20, 3, 1, 3, 1, 20, 3, 1, 3, 0});
  for (unsigned i = 0; i < tail.size() * 4; ++i)
    if (bytes[138 + i] != ((tail[i / 4] >> (8 * (i % 4))) & 255)) return 39;
  if (!model.apply(bytes) || model.child(0, 0) != 2 || model.child(0, 1) != 1) return 30;
  if (model.field(1, 0).size() != Record::size + 6 || model.field(1, 1).size() != Record::size ||
      !model.field(1, 3).empty() || Record::value(model.field(2, 2).data()) != 7) return 31;
  // A valid removal followed by a bad operation must roll back both.
  std::array<std::uint8_t, Batch::size + 2 * Record::size> more{};
  Batch::write(more.data(), version, more.size(), 2);
  auto* first = more.data() + Batch::size;
  Record::write(first, Record::size, Kind::Remove, 2, 0, 0);
  auto* last = first + Record::size;
  Record::write(last, Record::size, Kind::Insert, 1, 2, 0);
  if (model.apply(more) || model.child(0,0) != 2) return 32;
  Record::write(last, Record::size, 999, 1, 0, 0);
  if (model.apply(more) || model.child(0,0) != 2) return 33;
  Record::write(last, UINT32_MAX, Kind::Text, 1, 0, Value::String);
  if (model.apply(more) || model.child(0,0) != 2) return 34;
  Record::write(last, Record::size, Kind::Text, 1, 0, Value::String);
  if (!model.apply(more) || model.child(0,0) != 1 || model.field(1,0).size() != Record::size ||
      model.field(1,1).empty() || !model.field(2,2).empty()) return 35;
  Model empty;
  bytes[0]++;
  if (empty.apply(bytes) || empty.child(0,0)) return 36;
  return 0;
}

#ifdef __wasm__
static Sample buffer;
extern "C" __attribute__((export_name("fixture"))) std::uint8_t* write_fixture() {
  buffer = fixture();
  return buffer.data();
}
extern "C" __attribute__((export_name("verify_fixture"))) int verify_fixture() {
  lc::engine::Model model;
  return model.apply(buffer) && buffer == fixture();
}
#endif
