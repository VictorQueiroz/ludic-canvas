// Hands complete frames from one producing thread to one drawing thread. The
// newest frame wins, neither side waits for the other, and a frame being drawn
// is never written. The same code runs on std::thread and in Web Workers.
#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <span>

namespace ludic::threading {

struct Frame {
  std::uint32_t id = 0;
  std::span<const float> commands;
};

/** Sleeping is the one operation each platform supplies. */
struct StandardPark {
  static void wait(std::atomic<std::uint32_t> &word, std::uint32_t seen) { word.wait(seen, std::memory_order_acquire); }
  static void notify(std::atomic<std::uint32_t> &word) { word.notify_one(); }
};

template <std::size_t Capacity, typename Park = StandardPark> class Mailbox {
public:
  /** Producer only. False if the frame does not fit; the previous frame stays current. */
  bool publish(std::uint32_t id, std::span<const float> commands) {
    if (commands.size() > Capacity)
      return false;
    Slot &slot = slots_[writing_];
    std::ranges::copy(commands, slot.commands.begin());
    slot.length = commands.size();
    slot.id = id;
    // Release the slot's contents, and take whichever slot was waiting.
    writing_ = waiting_.exchange(writing_ | fresh, std::memory_order_acq_rel) & index;
    Park::notify(waiting_);
    return true;
  }

  /** Drawing thread only. Sleeps until a frame that has not been drawn is waiting. */
  Frame wait() {
    std::uint32_t seen = waiting_.load(std::memory_order_acquire);
    while ((seen & fresh) == 0) {
      Park::wait(waiting_, seen);
      seen = waiting_.load(std::memory_order_acquire);
    }
    drawing_ = waiting_.exchange(drawing_, std::memory_order_acq_rel) & index;
    const Slot &slot = slots_[drawing_];
    return {.id = slot.id, .commands = std::span(slot.commands).first(slot.length)};
  }

private:
  struct Slot {
    std::array<float, Capacity> commands{};
    std::size_t length = 0;
    std::uint32_t id = 0;
  };
  static constexpr std::uint32_t index = 3;
  static constexpr std::uint32_t fresh = 4;

  std::array<Slot, 3> slots_{};
  std::uint32_t writing_ = 0;
  std::uint32_t drawing_ = 1;
  alignas(64) std::atomic<std::uint32_t> waiting_{2};
};

} // namespace ludic::threading
