#include "layout.hpp"
#include "wire.hpp"
#include "../layout/style.hpp"

#include <bit>
#include <charconv>
#include <memory>
#include <cmath>
#include <cstdlib>
#include <new>
#include <limits>
#include <string_view>
#include <utility>

namespace lc::engine {
using namespace wire;
using namespace lc::layout;
namespace {
using Bytes = std::span<const std::uint8_t>;
float number(Bytes field, float fallback = YGUndefined) {
  if (field.empty() || Record::kind(field.data()) != Kind::Update ||
      Record::value(field.data()) != Value::Number)
    return fallback;
  std::uint64_t bits = 0;
  for (int i = 7; i >= 0; --i) bits = (bits << 8) | field[Record::size + i];
  const auto value = std::bit_cast<double>(bits);
  return std::abs(value) <= std::numeric_limits<float>::max() ? static_cast<float>(value) : fallback;
}

bool equals(Bytes field, std::string_view value) {
  if (field.size() != Record::size + value.size() * 2 || Record::kind(field.data()) != Kind::Update ||
      Record::value(field.data()) != Value::String)
    return false;
  for (auto c : value) {
    if (field[Record::size] != static_cast<std::uint8_t>(c) || field[Record::size + 1]) return false;
    field = field.subspan(2);
  }
  return true;
}

float percent(Bytes field) {
  if (field.size() < Record::size + 4 || Record::kind(field.data()) != Kind::Update ||
      Record::value(field.data()) != Value::String || field[field.size() - 2] != '%' || field.back())
    return YGUndefined;
  // Convert UTF-16 decimal syntax without depending on the process locale.
  const auto length = (field.size() - Record::size) / 2 - 1;
  // NOLINTNEXTLINE(modernize-avoid-c-arrays): runtime length, and the allocation must not throw.
  std::unique_ptr<char[]> text(new (std::nothrow) char[length]);
  if (!text) return YGUndefined;
  for (auto i = Record::size; i < field.size() - 2; i += 2) {
    if (field[i + 1] || field[i] > 127) return YGUndefined;
    text[(i - Record::size) / 2] = static_cast<char>(field[i]);
  }
  const auto* first = text.get();
  const auto* end = first + length;
  // The size check above leaves at least one digit position, and the loop fills all of them.
  // NOLINTNEXTLINE(clang-analyzer-core.UndefinedBinaryOperatorResult): the analyzer misses that bound.
  if (*first == '+' && length > 1 && first[1] != '-') ++first;  // from_chars only accepts a leading minus
  double value{};
  const auto result = std::from_chars(first, end, value);
  if (result.ec != std::errc{} || result.ptr != end || !std::isfinite(value) ||
      std::abs(value) > std::numeric_limits<float>::max()) return YGUndefined;
  return static_cast<float>(value);
}

void configure(YGNodeRef node, const Model& model, unsigned id) {
  using namespace Style;
  auto enumeration = [&](unsigned key, EnumProp prop, std::initializer_list<std::string_view> names) {
    auto field = model.field(id, key);
    if (field.empty()) return;
    int index = 0;
    for (auto name : names) {
      if (equals(field, name)) {
        setEnum(node, std::to_underlying(prop), index);
        return;
      }
      ++index;
    }
  };
  if (model.kind(id) == Host::line) YGNodeStyleSetPositionType(node, YGPositionTypeAbsolute);
  enumeration(display, EnumProp::Display, {"flex", "none"});
  enumeration(position, EnumProp::PositionType, {"static", "relative", "absolute"});
  enumeration(flexDirection, EnumProp::FlexDirection, {"column", "column-reverse", "row", "row-reverse"});
  enumeration(justifyContent, EnumProp::JustifyContent,
              {"flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"});
  const std::initializer_list<std::string_view> alignment = {"auto",          "flex-start",   "center",
                                                             "flex-end",      "stretch",      "baseline",
                                                             "space-between", "space-around", "space-evenly"};
  enumeration(alignItems, EnumProp::AlignItems, alignment);
  enumeration(alignSelf, EnumProp::AlignSelf, alignment);
  enumeration(alignContent, EnumProp::AlignContent, alignment);
  enumeration(flexWrap, EnumProp::FlexWrap, {"nowrap", "wrap", "wrap-reverse"});
  enumeration(overflow, EnumProp::Overflow, {"visible", "hidden", "scroll"});
  auto scalar = [&](unsigned key, NumberProp prop) {
    const auto v = number(model.field(id, key));
    if (std::isfinite(v)) setNumber(node, std::to_underlying(prop), v);
  };
  scalar(flex, NumberProp::Flex);
  scalar(flexGrow, NumberProp::FlexGrow);
  scalar(flexShrink, NumberProp::FlexShrink);
  scalar(aspectRatio, NumberProp::AspectRatio);
  auto length = [&](unsigned key, LengthProp prop, unsigned slot = 0) {
    const auto field = model.field(id, key);
    if (field.empty()) return;
    float v = number(field);
    auto unit = Unit::Point;
    if (!std::isfinite(v)) {
      v = percent(field);
      if (std::isfinite(v))
        unit = Unit::Percent;
      else if (equals(field, "auto"))
        unit = Unit::Auto;
      else
        return;
    }
    setLengthProperty(node, std::to_underlying(prop), slot, v, std::to_underlying(unit));
  };
  length(top, LengthProp::Position, YGEdgeTop);
  length(left, LengthProp::Position, YGEdgeLeft);
  length(right, LengthProp::Position, YGEdgeRight);
  length(bottom, LengthProp::Position, YGEdgeBottom);
  length(margin, LengthProp::Margin, YGEdgeAll);
  length(marginX, LengthProp::Margin, YGEdgeHorizontal);
  length(marginY, LengthProp::Margin, YGEdgeVertical);
  length(marginTop, LengthProp::Margin, YGEdgeTop);
  length(marginBottom, LengthProp::Margin, YGEdgeBottom);
  length(marginLeft, LengthProp::Margin, YGEdgeLeft);
  length(marginRight, LengthProp::Margin, YGEdgeRight);
  length(padding, LengthProp::Padding, YGEdgeAll);
  length(paddingX, LengthProp::Padding, YGEdgeHorizontal);
  length(paddingY, LengthProp::Padding, YGEdgeVertical);
  length(paddingTop, LengthProp::Padding, YGEdgeTop);
  length(paddingBottom, LengthProp::Padding, YGEdgeBottom);
  length(paddingLeft, LengthProp::Padding, YGEdgeLeft);
  length(paddingRight, LengthProp::Padding, YGEdgeRight);
  length(width, LengthProp::Width);
  length(height, LengthProp::Height);
  length(minWidth, LengthProp::MinWidth);
  length(minHeight, LengthProp::MinHeight);
  length(maxWidth, LengthProp::MaxWidth);
  length(maxHeight, LengthProp::MaxHeight);
  length(flexBasis, LengthProp::FlexBasis);
  length(gap, LengthProp::Gap, YGGutterAll);
  length(rowGap, LengthProp::Gap, YGGutterRow);
  length(columnGap, LengthProp::Gap, YGGutterColumn);
}
}  // namespace

struct Layout::Entry {
  Entry* next{};
  unsigned id{};
  YGNodeRef yoga{};
  Measure measure{};
  void* context{};
  YGSize intrinsic{};
};

void Layout::clear() noexcept {
  while (auto* e = entries) {
    entries = e->next;
    YGNodeFree(e->yoga);
    std::free(e);
  }
  viewport = nullptr;
  count = 0;
}

Layout::~Layout() {
  std::free(previous);
  std::free(output);
  clear();
  if (config) YGConfigFree(config);
}

YGNodeConstRef Layout::node(std::uint32_t id) const noexcept {
  for (auto* e = entries; e; e = e->next)
    if (e->id == id) return e->yoga;
  return nullptr;
}

bool Layout::solve(float width, float height, float scale, Measure measure,
                   void* context) noexcept {
  if (!std::isfinite(width) || !std::isfinite(height) || !std::isfinite(scale) || width < 0 || height < 0 ||
      scale < 0)
    return false;
  ++passes;
  if (!config) config = YGConfigNew();
  YGConfigSetPointScaleFactor(config, scale);
  // Keep the tree through viewport changes. A provider context is borrowed
  // only for one solve, so never reuse its measurements across calls.
  if (!measure && viewport && revision == model.revision()) {
    YGNodeCalculateLayout(viewport, width, height, YGDirectionLTR);
    return true;
  }
  clear();
  auto create = [&](unsigned id) -> YGNodeRef {
    auto* storage = std::malloc(sizeof(Entry));
    if (!storage) return nullptr;
    auto* n = YGNodeNewWithConfig(config);
    entries = new (storage) Entry{entries, id, n, measure, context};
    YGNodeSetContext(n, entries);
    ++count;
    return n;
  };
  auto* root = create(0);
  if (!root) return false;
  auto* parent = root;
  while (parent) {
    auto* owner = static_cast<Entry*>(YGNodeGetContext(parent));
    const auto index = YGNodeGetChildCount(parent);
    const auto id = model.child(owner->id, index);
    if (!id) {
      parent = YGNodeGetOwner(parent);
      continue;
    }
    auto* n = create(id);
    if (!n) {
      clear();
      return false;
    }
    configure(n, model, id);
    YGNodeInsertChild(parent, n, index);
    if (model.kind(id) == Host::text) {
      if (!measure) {
        const auto w = number(model.field(id, State::measuredWidth));
        const auto h = number(model.field(id, State::measuredHeight));
        if (!(w >= 0 && h >= 0)) {
          clear();
          return false;
        }
        entries->intrinsic = {w, h};
      }
      YGNodeSetMeasureFunc(n, [](YGNodeConstRef text, float w, YGMeasureMode wm, float h, YGMeasureMode hm) {
        const auto* entry = static_cast<Entry*>(YGNodeGetContext(text));
        if (!entry->measure) return entry->intrinsic;
        return entry->measure(entry->context, entry->id, w, wm, h, hm);
      });
    } else
      parent = n;
  }
  YGNodeCalculateLayout(root, width, height, YGDirectionLTR);
  if (!measure) {
    viewport = root;
    revision = model.revision();
  } else {
    for (auto* e = entries; e; e = e->next) {
      e->measure = nullptr;
      e->context = nullptr;
    }
  }
  return true;
}

struct Layout::Row {
  unsigned id, generation, parent;
  float x, y, width, height;
  bool operator==(const Row&) const = default;
};

const std::uint8_t* Layout::geometry(float width, float height, float scale, bool force) noexcept {
  if (!force && output && viewport && delivered == model.revision() && lastPass == passes &&
      width == lastWidth && height == lastHeight && scale == lastScale) {
    Geometry::write(output, version, Geometry::size, 0, passes);
    return output;
  }
  if (force) clear();
  if (!solve(width, height, scale)) return nullptr;
  static_assert(sizeof(Row) <= Box::size);
  const auto capacity = (UINT32_MAX - Geometry::size) / Box::size;
  if (count > capacity || previousCount > capacity - count) return nullptr;
  auto* current = static_cast<Row*>(std::malloc(count * sizeof(Row)));
  if (!current) return nullptr;
  auto* batch = static_cast<std::uint8_t*>(std::realloc(output, Geometry::size + (count + previousCount) * Box::size));
  if (!batch) {
    std::free(current);
    return nullptr;
  }
  output = batch;
  unsigned i = 0;
  for (auto* e = entries; e; e = e->next) {
    auto* n = e->yoga;
    auto* parent = YGNodeGetOwner(n);
    // NOLINTNEXTLINE(clang-analyzer-security.ArrayBound): count is the length of the entries list.
    current[i++] = {e->id, model.generation(e->id), parent ? static_cast<Entry*>(YGNodeGetContext(parent))->id : 0,
                    YGNodeLayoutGetLeft(n), YGNodeLayoutGetTop(n), YGNodeLayoutGetWidth(n), YGNodeLayoutGetHeight(n)};
  }
  // Monotonic IDs are sparse. Merge sorted rows rather than indexing by
  // the largest ID, and distinguish a recycled ID from the old generation.
  std::qsort(current, count, sizeof(Row), [](const void* a, const void* b) {
    const auto x = static_cast<const Row*>(a)->id, y = static_cast<const Row*>(b)->id;
    return (x > y) - (x < y);
  });
  unsigned rows = 0;
  auto emit = [&](const Row& row, bool removed) {
    Box::write(batch + Geometry::size + static_cast<std::size_t>(rows++) * Box::size, row.id, row.generation, row.parent,
               std::bit_cast<unsigned>(row.x), std::bit_cast<unsigned>(row.y),
               std::bit_cast<unsigned>(row.width), std::bit_cast<unsigned>(row.height), removed);
  };
  unsigned old = 0;
  for (i = 0; i < count; ++i) {
    const auto& row = current[i];
    while (old < previousCount && previous[old].id < row.id) emit(previous[old++], true);
    if (old < previousCount && previous[old].id == row.id) {
      const bool unchanged = previous[old++] == row;
      if (unchanged && !force) continue;
    }
    emit(row, false);
  }
  while (old < previousCount) emit(previous[old++], true);
  Geometry::write(batch, version, Geometry::size + rows * Box::size, rows, passes);
  std::free(previous);
  previous = current;
  previousCount = count;
  lastWidth = width;
  lastHeight = height;
  lastScale = scale;
  lastPass = passes;
  delivered = model.revision();
  return batch;
}
}  // namespace lc::engine
