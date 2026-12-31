#include "layout.hpp"
#include "scene.hpp"
#include "wire.hpp"

#include <array>
#include <bit>
#include <string_view>

namespace {
using namespace lc::wire;
struct Fixture {
  std::array<std::uint8_t, 2048> bytes{};
  unsigned length = Batch::size;
  unsigned count = 0;

  void add(unsigned op, unsigned id, unsigned key = 0, unsigned value = 0, unsigned extra = 0) {
    Record::write(bytes.data() + length, Record::size + extra, op, id, key, value);
    ++count;
    length += Record::size;
  }
  void scalar(unsigned id, unsigned key, double n) {
    add(Kind::Update, id, key, Value::Number, 8);
    auto bits = std::bit_cast<std::uint64_t>(n);
    for (unsigned i = 0; i < 8; i++) bytes[length++] = bits >> (8 * i);
  }
  void string(unsigned id, unsigned key, std::string_view s) {
    add(Kind::Update, id, key, Value::String, 2 * s.size());
    for (auto c : s) {
      bytes[length++] = c;
      bytes[length++] = 0;
    }
  }
  bool apply(lc::engine::Model& model) {
    Batch::write(bytes.data(), version, length, count);
    const bool result = model.apply({bytes.data(), length});
    count = 0;
    length = Batch::size;
    return result;
  }
};

YGSize measure(void* ctx, unsigned id, float, YGMeasureMode, float, YGMeasureMode) noexcept {
  if (id == 5) ++*static_cast<unsigned*>(ctx);
  return {18, 7};
}
}  // namespace

int layout_contract() {
  using namespace lc::engine;
  Engine engine;
  const auto root = engine.create();
  if (!root) return 40;
  auto& model = *engine.model(root);
  auto& tree = *engine.layout(root);
  Fixture f;
  for (unsigned i = 1; i <= 5; i++) {
    f.add(Kind::Create, i, i == 5 ? Host::text : Host::view);
    f.add(Kind::Insert, i, i == 1 ? 0 : 1);
  }
  f.string(1, Style::flexDirection, "row");
  f.string(1, Style::flexWrap, "wrap");
  f.string(1, Style::alignItems, "flex-start");
  f.string(2, Style::width, "60%");
  f.scalar(2, Style::height, 10);
  f.scalar(3, Style::width, 51);
  f.scalar(3, Style::height, 14);
  f.string(4, Style::position, "absolute");
  f.scalar(4, Style::top, 2.25);
  f.scalar(4, Style::left, 3.25);
  f.scalar(4, Style::width, 12);
  f.scalar(4, Style::height, 5);
  unsigned calls = 0;
  auto solve = [&] { return f.apply(model) && tree.solve(100, 80, 2, measure, &calls); };
  if (!solve() || tree.size() != 6 || !calls) return 41;
  if (YGNodeLayoutGetWidth(tree.node(2)) != 60 || YGNodeLayoutGetTop(tree.node(3)) != 10) return 42;
  if (YGNodeLayoutGetTop(tree.node(4)) != 2.5f || YGNodeLayoutGetLeft(tree.node(4)) != 3.5f) return 43;
  if (YGNodeLayoutGetLeft(tree.node(5)) != 51 || YGNodeLayoutGetHeight(tree.node(5)) != 7) return 44;
  for (const auto* length : {"5e1%", "+50%", ".5e+2%", "500e-1%"}) {
    f.string(2, Style::width, length);
    if (!solve() || YGNodeLayoutGetWidth(tree.node(2)) != 50) return 47;
  }
  f.string(2, Style::display, "none");
  f.add(Kind::Insert, 5, 3);
  if (!solve() || YGNodeLayoutGetWidth(tree.node(2)) != 0 || YGNodeGetChildCount(tree.node(3)) != 1 ||
      tree.size() != 6)
    return 45;
  f.add(Kind::Remove, 3);
  calls = 0;
  if (!solve() || tree.node(5) || tree.size() != 4 || calls) return 46;
  const auto* first = tree.geometry(100, 80, 2, false);
  if (!first || Geometry::count(first) != 4) return 47;
  const auto pass = Geometry::passes(first);
  f.scalar(4, Style::opacity, 0.2);
  if (!f.apply(model)) return 48;
  const auto* stable = tree.geometry(100, 80, 2, false);
  if (!stable || Geometry::passes(stable) != pass || Geometry::count(stable)) return 49;
  f.scalar(4, Style::left, 17);
  if (!f.apply(model)) return 50;
  const auto* sparse = tree.geometry(100, 80, 2, false);
  if (!sparse || Geometry::count(sparse) != 1 || Box::id(sparse + Geometry::size) != 4) return 51;
  return 0;
}
