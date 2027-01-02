// What every host of native/compositor binds in the same way.
#pragma once
#include "compositor/wire.hpp"
#include "engine.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <limits>

namespace lc {
/** The first field of a commit in native/compositor/wire.cpp. */
inline constexpr double commitKind = 1;

inline uint32_t checkedUnsigned(double value) {
  if (!std::isfinite(value) || value < 0 || value > std::numeric_limits<uint32_t>::max() || std::floor(value) != value)
    throw std::runtime_error("Invalid layer or field");
  return static_cast<uint32_t>(value);
}

/** What a typed array of this type holds. */
template <class Number> std::vector<Number> numbers(jsi::Runtime &rt, const jsi::Value &value) {
  const auto array = value.asObject(rt);
  const auto buffer = array.getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
  const auto size = [&](const char *name) {
    return static_cast<size_t>(array.getProperty(rt, name).asNumber());
  };
  const size_t offset = size("byteOffset"), bytes = size("byteLength");
  if (size("BYTES_PER_ELEMENT") != sizeof(Number) || offset > buffer.size(rt) ||
      bytes > buffer.size(rt) - offset || bytes > size_t{256} * 1024 * 1024)
    throw std::runtime_error("Invalid array for the compositor");
  std::vector<Number> result(bytes / sizeof(Number));
  if (bytes != 0)
    std::memcpy(result.data(), buffer.data(rt) + offset, bytes);
  return result;
}

template <size_t width> std::vector<std::array<double, width>> rows(const std::vector<double> &values) {
  if (values.size() % width != 0 || !std::ranges::all_of(values, [](double value) { return std::isfinite(value); }))
    throw std::runtime_error("Invalid table for the compositor");
  std::vector<std::array<double, width>> result(values.size() / width);
  for (size_t i = 0; i < values.size(); i++)
    result[i / width][i % width] = values[i];
  return result;
}

/** Messages to the compositor of a surface and its results. `find` gives the root, or throws. */
template <class Find> void bindMessages(Engine &engine, Find find) {
  engine.bind("compositorSend", 2, [find](auto &rt, const auto &, const auto *args, size_t count) {
    compositor::Packet packet{.fields = numbers<double>(rt, args[1]), .commands = {}, .pixels = {}};
    if (!packet.fields.empty() && count > 2 && args[2].isObject()) {
      if (packet.fields[0] == commitKind)
        packet.commands = numbers<float>(rt, args[2]);
      else
        packet.pixels = numbers<std::uint8_t>(rt, args[2]);
    }
    auto message = compositor::decode(std::move(packet));
    if (!message)
      throw std::runtime_error("Invalid compositor message");
    find(args[0]).send(std::move(*message));
    return jsi::Value::undefined();
  });
  engine.bind("compositorResults", 1, [find](auto &rt, const auto &, const auto *args, size_t) {
    const auto results = find(args[0]).drain();
    if (results.empty())
      return jsi::Value::undefined();
    std::vector<double> fields;
    compositor::encode(results, fields);
    auto array = rt.global().getPropertyAsFunction(rt, "Float64Array").callAsConstructor(rt, static_cast<double>(fields.size()));
    auto buffer = array.asObject(rt).getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
    std::memcpy(buffer.data(rt), fields.data(), fields.size() * sizeof(double));
    return array;
  });
}
} // namespace lc
