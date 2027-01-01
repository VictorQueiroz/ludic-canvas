#pragma once
#include "lane.hpp"
namespace lc::platform {
class InlineHost final : public Host {
  std::vector<Factory> factories;
  Clock clock;
  std::size_t limit;
  Lane lane;
  Id next = 1;

public:
  InlineHost(Factories, Clock, std::size_t capacity = defaultLimit);
  Id start(unsigned kind) override;
  bool post(Id, Bytes) override;
  void drain(const Callback&) override;
  void stop(Id) override;
  void turn();
};
} // namespace lc::platform
