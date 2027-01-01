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

inline void readFace(jsi::Runtime &rt, const jsi::Object &style, TextFace &face) {
  const auto read = [&](const char *name) { return style.getProperty(rt, name); };
  const auto font = style.getProperty(rt, "font");
  if (!font.isUndefined())
    face.families.clear();
  if (font.isString())
    face.families.push_back(font.asString(rt).utf8(rt));
  else if (!font.isUndefined()) {
    const auto list = font.asObject(rt).asArray(rt);
    const auto size = list.size(rt);
    if (size > 64)
      throw std::runtime_error("Too many native font families");
    for (size_t i = 0; i < size; ++i)
      face.families.push_back(list.getValueAtIndex(rt, i).asString(rt).utf8(rt));
  }
  if (auto value = read("tracking"); !value.isUndefined())
    face.tracking = value.asNumber();
  if (auto value = read("lineHeight"); !value.isUndefined())
    face.lineHeight = value.asNumber();
}

inline void readSpans(jsi::Runtime &rt, const jsi::Object &style, TextRequest &request) {
  const auto list = style.getProperty(rt, "spans").asObject(rt).asArray(rt);
  const auto count = list.size(rt);
  if (!count || count > 100000)
    throw std::runtime_error("Invalid native span count");
  for (size_t i = 0; i < count; ++i) {
    const auto item = list.getValueAtIndex(rt, i).asObject(rt);
    TextSpan span{static_cast<const TextFace &>(request)};
    readFace(rt, item, span);
    if (auto value = item.getProperty(rt, "size"); !value.isUndefined())
      span.size = value.asNumber();
    if (auto value = item.getProperty(rt, "weight"); !value.isUndefined())
      span.weight = value.asNumber();
    span.start = textIndex(item.getProperty(rt, "start").asNumber());
    span.end = textIndex(item.getProperty(rt, "end").asNumber());
    const auto pads = item.getProperty(rt, "pads");
    if (!pads.isUndefined()) {
      const auto edges = pads.asObject(rt).asArray(rt);
      const auto length = edges.size(rt);
      if (length > 100000 - request.padding.size())
        throw std::runtime_error("Too many native span edges");
      for (size_t j = 0; j < length; ++j) {
        const auto edge = edges.getValueAtIndex(rt, j).asObject(rt);
        request.padding.push_back({span.start, textIndex(edge.getProperty(rt, "end").asNumber()),
                                   textIndex(edge.getProperty(rt, "order").asNumber()),
                                   edge.getProperty(rt, "room").asNumber()});
      }
    }
    request.spans.push_back(std::move(span));
  }
}

inline TextRequest textRequest(jsi::Runtime &rt, const jsi::Value *args, bool styled) {
  TextRequest request;
  request.text = args[1].asString(rt).utf8(rt);
  const auto style = args[2].asObject(rt);
  request.width = args[3].asNumber();
  request.weight = args[4].asNumber();
  request.selection = args[5].asBool();
  request.size = style.getProperty(rt, "size").asNumber();
  readFace(rt, style, request);
  if (styled)
    readSpans(rt, style, request);
  else if (!style.getProperty(rt, "spans").isUndefined())
    throw std::runtime_error("Native spans require shapeTextSpans");
  const auto read = [&](const char *name) { return style.getProperty(rt, name); };
  if (auto value = read("maxLines"); !value.isUndefined())
    request.maxLines = textIndex(value.asNumber());
  if (auto value = read("align"); !value.isUndefined())
    request.align = value.asString(rt).utf8(rt);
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
template <typename Lookup, typename Shape = decltype(&shapeText)>
void bindText(Engine &engine, Lookup store, Shape make = &shapeText) {
  const auto shape = [store, make](bool styled) {
    return [store, make, styled](jsi::Runtime &rt, const auto &, const auto *args, size_t) {
      const auto run = make(textRequest(rt, args, styled));
      jsi::Object result(rt);
      result.setProperty(rt, "width", double(run->width));
      result.setProperty(rt, "height", double(run->height));
      if (styled) {
        jsi::Array runs(rt, run->fragments.size());
        for (size_t i = 0; i < run->fragments.size(); ++i) {
          const auto &part = run->fragments[i];
          jsi::Object row(rt);
          row.setProperty(rt, "span", double(part.span));
          row.setProperty(rt, "line", double(part.line));
          row.setProperty(rt, "x0", double(part.x0));
          row.setProperty(rt, "x1", double(part.x1));
          row.setProperty(rt, "baseline", double(part.baseline));
          row.setProperty(rt, "size", double(part.size));
          row.setProperty(rt, "ascender", double(part.ascender));
          row.setProperty(rt, "descender", double(part.descender));
          row.setProperty(rt, "lead", double(part.lead));
          row.setProperty(rt, "tail", double(part.tail));
          runs.setValueAtIndex(rt, i, std::move(row));
        }
        result.setProperty(rt, "runs", std::move(runs));
      }
      result.setProperty(rt, "id", double(store(args[0]).add(run)));
      return result;
    };
  };
  engine.bind("shapeText", 6, shape(false));
  engine.bind("shapeTextSpans", 6, shape(true));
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
