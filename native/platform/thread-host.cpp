#include "thread-host.hpp"
#include "lane.hpp"
#include "plan.hpp"
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <utility>

namespace lc::platform {
using namespace std::chrono;
struct ThreadHost::Worker {
  ThreadOptions options;
  std::mutex mutex;
  std::condition_variable changed;
  std::map<Id, std::size_t> waiting;
  std::vector<std::pair<Id, Factory>> changes;
  Batch input, output;
  bool done = false;
  std::thread thread;

  // With exceptions disabled, failure to start a native thread is fatal.
  explicit Worker(ThreadOptions config) : options(std::move(config)), thread([this] { run(); }) {}
  Worker(const Worker&) = delete;
  Worker& operator=(const Worker&) = delete;
  ~Worker() { thread.join(); }
  [[nodiscard]] Time now() const {
    return options.clock ? options.clock()
                         : duration_cast<microseconds>(steady_clock::now().time_since_epoch()).count();
  }
  void run() {
    Lane lane;
    std::unique_lock lock(mutex);
    while (!done) {
      auto deadline = lane.due();
      auto time = now();
      if (input.empty() && changes.empty() && (!deadline || *deadline > time)) {
        if (deadline)
          changed.wait_for(lock, microseconds(std::min<Time>(*deadline - time, 1000000000)));
        else
          changed.wait(lock);
        continue;
      }
      auto edits = std::exchange(changes, {});
      auto messages = std::exchange(input, {});
      lock.unlock();
      for (auto [id, factory] : edits) {
        if (factory)
          lane.open(id, factory);
        else
          lane.close(id);
      }
      lane.turn(time, messages, [this](Id id, std::size_t cost) {
        std::scoped_lock guard(mutex);
        auto it = waiting.find(id);
        if (done || it == waiting.end())
          return false;
        it->second -= cost;
        return true;
      });
      auto answers = lane.take();
      lock.lock();
      auto before = output.size();
      for (auto& m : answers)
        if (waiting.contains(m.id))
          output.push_back(std::move(m));
      if (!done && output.size() > before && options.notify) {
        lock.unlock();
        options.notify();
        lock.lock();
      }
    }
  }
};
ThreadHost::ThreadHost(Factories kinds, unsigned lanes, const ThreadOptions& options)
    : factories(kinds.begin(), kinds.end()), counts(lanes) {
  for (unsigned i = 0; i < lanes; ++i)
    workers.push_back(std::make_unique<Worker>(options));
}
ThreadHost::~ThreadHost() {
  for (auto& w : workers) {
    std::scoped_lock guard(w->mutex);
    w->done = true;
    w->changed.notify_one();
  }
  workers.clear();
}
Id ThreadHost::start(unsigned kind) {
  if (!next || kind >= factories.size() || !factories[kind] || workers.empty())
    return 0;
  auto index = static_cast<std::size_t>(place(counts));
  auto& w = *workers[index];
  std::scoped_lock guard(w.mutex);
  auto id = next++;
  routes.emplace(id, index);
  ++counts[index];
  w.waiting.emplace(id, 0);
  w.changes.emplace_back(id, factories[kind]);
  w.changed.notify_one();
  return id;
}
bool ThreadHost::post(Id id, Bytes bytes) {
  auto route = routes.find(id);
  if (route == routes.end())
    return false;
  auto& w = *workers[route->second];
  std::scoped_lock guard(w.mutex);
  auto& waiting = w.waiting[id];
  auto cost = std::max<std::size_t>(1, bytes.size());
  if (cost > w.options.limit - waiting)
    return false;
  waiting += cost;
  w.input.push_back({id, {bytes.begin(), bytes.end()}});
  w.changed.notify_one();
  return true;
}
void ThreadHost::stop(Id id) {
  auto route = routes.find(id);
  if (route == routes.end())
    return;
  auto& w = *workers[route->second];
  --counts[route->second];
  routes.erase(route);
  std::scoped_lock guard(w.mutex);
  w.waiting.erase(id);
  auto stopped = [id](const Message& m) { return m.id == id; };
  std::erase_if(w.input, stopped);
  std::erase_if(w.output, stopped);
  w.changes.emplace_back(id, nullptr);
  w.changed.notify_one();
}
void ThreadHost::drain(const Callback& callback) {
  for (auto& w : workers) {
    Batch answers;
    {
      std::scoped_lock guard(w->mutex);
      answers.swap(w->output);
    }
    for (const auto& m : answers)
      if (routes.contains(m.id))
        callback(m.id, m.bytes);
  }
}
} // namespace lc::platform
