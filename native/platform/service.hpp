#pragma once
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
namespace lc::platform {
using Bytes = std::span<const std::byte>;
using Time = std::int64_t; // Monotonic microseconds.
using Id = std::uint32_t;
struct Outbox {
  virtual ~Outbox() = default;
  virtual void send(Bytes) = 0;
};
struct Service {
  virtual ~Service() = default;
  virtual void receive(Bytes, Time now, Outbox&) = 0;
  virtual std::optional<Time> due() const { return {}; }
  virtual void wake(Time, Outbox&) {}
};
using Factory = std::unique_ptr<Service> (*)();
using Factories = std::span<const Factory>;
} // namespace lc::platform
