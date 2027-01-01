#include "relay.hpp"
#include <algorithm>
#include <array>
#include <ranges>
#include <vector>
namespace lc::platform {
namespace {
// Little endian: echo payload, remind u32 + u64, cancel u32, burn u32.
std::uint64_t read(Bytes bytes) {
  std::uint64_t result = 0;
  for (auto byte : std::views::reverse(bytes))
    result = (result << 8) | std::to_integer<unsigned>(byte);
  return result;
}
void write(std::span<std::byte> bytes, std::uint64_t value) {
  for (auto& byte : bytes) {
    byte = static_cast<std::byte>(value & 255);
    value >>= 8;
  }
}
class Relay final : public Service {
  struct Reminder {
    Id id;
    Time time;
  };
  std::vector<Reminder> pending;

public:
  void receive(Bytes bytes, Time, Outbox& out) override {
    auto op = bytes.empty() ? 0 : std::to_integer<unsigned>(bytes.front());
    if (op == 1) {
      out.send(bytes.subspan(1));
      return;
    }
    if (bytes.size() >= 5) {
      auto id = static_cast<Id>(read(bytes.subspan(1, 4)));
      if (op == 2 && bytes.size() == 13 && pending.size() < 1024) {
        auto deadline = read(bytes.subspan(5));
        if (deadline <= 9007199254740991ULL) {
          auto time = static_cast<Time>(deadline);
          pending.insert(std::ranges::upper_bound(pending, time, {}, &Reminder::time), Reminder{id, time});
          return;
        }
      }
      if (op == 3 && bytes.size() == 5) {
        std::erase_if(pending, [id](Reminder r) { return r.id == id; });
        return;
      }
      if (op == 4 && bytes.size() == 5) {
        Id sum = 1;
        for (Id i = 0; i < id; ++i)
          sum = (sum ^ i) * 16777619U;
        std::array<std::byte, 4> result{};
        write(result, sum);
        out.send(result);
        return;
      }
    }
    constexpr std::array error{std::byte{255}};
    out.send(error);
  }
  [[nodiscard]] std::optional<Time> due() const override {
    if (pending.empty())
      return {};
    return pending.front().time;
  }
  void wake(Time now, Outbox& out) override {
    auto end = std::ranges::upper_bound(pending, now, {}, &Reminder::time);
    for (auto it = pending.begin(); it != end; ++it) {
      std::array<std::byte, 12> result{};
      write(std::span(result).first(4), it->id);
      write(std::span(result).subspan(4), it->time);
      out.send(result);
    }
    pending.erase(pending.begin(), end);
  }
};
} // namespace
std::unique_ptr<Service> relay() { return std::make_unique<Relay>(); }
} // namespace lc::platform
