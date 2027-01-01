// Messages and results as arrays of numbers, for a compositor whose application is JavaScript.
// src/browser/compositor/wire.ts is the other side.
//
// A message is a list of 64-bit floats: its kind, then its fields in the order of messages.hpp. Lists start
// with their length, and NaN stands for a value that was left out. What is large travels beside the list: the
// commands of a commit and the pixels of an image.
#pragma once

#include "messages.hpp"

#include <span>

namespace lc::compositor {
/** One message on its way in. */
struct Packet {
  std::vector<double> fields;
  std::vector<float> commands;
  std::vector<std::uint8_t> pixels;
};
/** Nothing if the fields are not exactly one message. */
std::optional<Message> decode(Packet &&packet);
/** Appends results: each is its kind, then its fields. */
void encode(std::span<const Result> results, std::vector<double> &fields);
} // namespace lc::compositor
