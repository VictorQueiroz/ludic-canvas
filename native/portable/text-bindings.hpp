#pragma once
#include "engine.hpp"
#include "text.hpp"
#include <cmath>

namespace lc {
inline uint32_t textIndex(double n) {
  if (!(n >= 0 && n <= UINT32_MAX && std::floor(n) == n))
    throw std::runtime_error("Invalid native text index");
  return static_cast<uint32_t>(n);
}

inline TextRequest textRequest(jsi::Runtime &rt, const jsi::Value *args) {
  TextRequest request;
  request.text = args[1].asString(rt).utf8(rt);
  const auto style = args[2].asObject(rt);
  request.width = args[3].asNumber();
  request.weight = args[4].asNumber();
  request.selection = args[5].asBool();
  request.size = style.getProperty(rt, "size").asNumber();
  const auto font = style.getProperty(rt, "font");
  if (font.isString())
    request.families.push_back(font.asString(rt).utf8(rt));
  else if (!font.isUndefined()) {
    const auto list = font.asObject(rt).asArray(rt);
    const auto size = list.size(rt);
    if (size > 64)
      throw std::runtime_error("Too many native font families");
    for (size_t i = 0; i < size; ++i)
      request.families.push_back(list.getValueAtIndex(rt, i).asString(rt).utf8(rt));
  }
  const auto read = [&](const char *name) { return style.getProperty(rt, name); };
  if (auto value = read("maxLines"); !value.isUndefined())
    request.maxLines = textIndex(value.asNumber());
  if (auto value = read("align"); !value.isUndefined())
    request.align = value.asString(rt).utf8(rt);
  if (auto value = read("tracking"); !value.isUndefined())
    request.tracking = value.asNumber();
  if (auto value = read("lineHeight"); !value.isUndefined())
    request.lineHeight = value.asNumber();
  auto flag = [&](const char *name, bool fallback = false) {
    const auto value = read(name);
    return value.isUndefined() ? fallback : value.asBool();
  };
  request.upper = flag("upper");
  request.rich = flag("rich");
  request.kerning = flag("kerning", true);
  request.ellipsis = flag("ellipsis");
  return request;
}

template <typename Sequence> jsi::Array numbers(jsi::Runtime &rt, const Sequence &data) {
  jsi::Array output(rt, data.size());
  for (size_t i = 0; i < data.size(); ++i)
    output.setValueAtIndex(rt, i, static_cast<double>(data[i]));
  return output;
}

// Resolve the surface only after reading JS properties: accessors can reenter
// the bridge and dispose it. No callback holds a pointer to a surface.
template <typename Lookup> void bindText(Engine &engine, Lookup store) {
  engine.bind("shapeText", 6, [store](auto &rt, const auto &, const auto *args, size_t) {
    const auto run = shapeText(textRequest(rt, args));
    jsi::Object result(rt);
    result.setProperty(rt, "width", double(run->width));
    result.setProperty(rt, "height", double(run->height));
    result.setProperty(rt, "id", double(store(args[0]).add(run)));
    return result;
  });
  engine.bind("releaseText", 2, [store](auto &, const auto &, const auto *args, size_t) {
    store(args[0]).release(textIndex(args[1].asNumber()));
    return jsi::Value::undefined();
  });
  engine.bind("textCarets", 2, [store](auto &rt, const auto &, const auto *args, size_t) {
    const auto run = store(args[0]).get(textIndex(args[1].asNumber()));
    return numbers(rt, run->carets());
  });
  engine.bind("textRange", 4, [store](auto &rt, const auto &, const auto *args, size_t) {
    const auto run = store(args[0]).get(textIndex(args[1].asNumber()));
    const auto boxes = run->range(textIndex(args[2].asNumber()), textIndex(args[3].asNumber()));
    jsi::Array result(rt, boxes.size());
    for (size_t i = 0; i < boxes.size(); ++i)
      result.setValueAtIndex(rt, i, numbers(rt, boxes[i]));
    return result;
  });
}
} // namespace lc
