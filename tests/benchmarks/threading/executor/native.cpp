// The mailbox on std::thread: frames arrive whole and in order, and the last always arrives.
#include "mailbox.hpp"

#include <chrono>
#include <cstdint>
#include <iostream>
#include <memory>
#include <thread>
#include <vector>

int main() {
  constexpr std::size_t capacity = std::size_t{24} * 2000;
  constexpr std::uint32_t frames = 20000;
  using Box = ludic::threading::Mailbox<capacity>;
  const auto box = std::make_unique<Box>();
  std::uint32_t drawn = 0;
  // One result per thread, combined after the join.
  bool received = true;
  bool published = true;
  std::thread executor([&] {
    for (std::uint32_t last = 0; last < frames; ++drawn) {
      const auto frame = box->wait();
      received = received && frame.id > last;
      for (const float value : frame.commands)
        received = received && value == static_cast<float>(frame.id);
      last = frame.id;
    }
  });
  std::vector<float> commands(capacity);
  double total = 0;
  for (std::uint32_t id = 1; id <= frames; ++id) {
    std::ranges::fill(commands, static_cast<float>(id));
    const auto start = std::chrono::steady_clock::now();
    published = box->publish(id, commands) && published;
    total += std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - start).count();
  }
  executor.join();
  const bool valid = received && published;
  std::cout << "valid " << valid << ", drawn " << drawn << " of " << frames << ", publish " << total / frames
            << " us\n";
  return valid ? 0 : 1;
}
