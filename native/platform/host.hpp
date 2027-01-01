#pragma once
#include "service.hpp"
#include <functional>
namespace lc::platform {
using Clock = std::function<Time()>;
using Callback = std::function<void(Id, Bytes)>;
inline constexpr std::size_t defaultLimit = 1U << 20;
// Call from the owner thread. Answers are borrowed during the callback.
struct Host {
  virtual ~Host() = default;
  virtual Id start(unsigned kind) = 0;
  virtual bool post(Id, Bytes) = 0;
  virtual void drain(const Callback&) = 0;
  virtual void stop(Id) = 0;
};
} // namespace lc::platform
