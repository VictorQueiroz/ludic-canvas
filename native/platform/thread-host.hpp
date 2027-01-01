#pragma once
#include "host.hpp"
#include <map>
#include <vector>
namespace lc::platform {
struct ThreadOptions {
  std::size_t limit = defaultLimit;
  Clock clock;
  std::function<void()> notify;
};
class ThreadHost final : public Host {
  struct Worker;
  std::vector<Factory> factories;
  std::vector<std::unique_ptr<Worker>> workers;
  std::vector<unsigned> counts;
  std::map<Id, std::size_t> routes;
  Id next = 1;

public:
  ThreadHost(Factories, unsigned lanes, const ThreadOptions& options = {});
  ~ThreadHost() override;
  Id start(unsigned kind) override;
  bool post(Id, Bytes) override;
  void drain(const Callback&) override;
  void stop(Id) override;
};
} // namespace lc::platform
