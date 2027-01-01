// The mailbox for WebAssembly threads. Every worker instantiates this module over one shared memory.
#include "mailbox.hpp"

#include <array>
#include <atomic>
#include <cstdint>
#include <span>

namespace {
constexpr std::size_t capacity = std::size_t{24} * 2000;
struct WorkerPark {
  static int *address(std::atomic<std::uint32_t> &word) { return reinterpret_cast<int *>(&word); }
  static void wait(std::atomic<std::uint32_t> &word, std::uint32_t seen) {
    __builtin_wasm_memory_atomic_wait32(address(word), static_cast<int>(seen), -1);
  }
  static void notify(std::atomic<std::uint32_t> &word) { __builtin_wasm_memory_atomic_notify(address(word), 1); }
};
constinit ludic::threading::Mailbox<capacity, WorkerPark> box;
constinit std::array<float, capacity> input{};
} // namespace

extern "C" {
float *frame_input() { return input.data(); }
bool frame_publish(std::uint32_t id, std::uint32_t length) {
  return length <= capacity && box.publish(id, std::span(input).first(length));
}
/** Sleeps for the next frame. Returns its id, or 0 if it was not whole. */
std::uint32_t frame_wait() {
  const auto frame = box.wait();
  const auto value = static_cast<float>(frame.id);
  return std::ranges::all_of(frame.commands, [value](float item) { return item == value; }) ? frame.id : 0;
}
}
