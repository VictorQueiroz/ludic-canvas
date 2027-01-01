#pragma once
#include "host.hpp"
#include <map>
#include <vector>
namespace lc::platform {
struct Message {
  Id id;
  std::vector<std::byte> bytes;
};
using Batch = std::vector<Message>;
class Lane {
  struct Entry {
    std::unique_ptr<Service> service;
    std::size_t waiting = 0;
  };
  std::map<Id, Entry> live;
  Batch input, output;

public:
  bool open(Id, Factory);
  bool close(Id);
  bool post(Id, Bytes, std::size_t limit = defaultLimit);
  std::optional<Time> due() const;
  void turn(Time now);
  // Thread hosts own their inbox and release capacity at dispatch.
  void turn(Time now, const Batch& messages, const std::function<bool(Id, std::size_t)>& active);
  Batch take();
  void drain(const Callback&);
};
} // namespace lc::platform
