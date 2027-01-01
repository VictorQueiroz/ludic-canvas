#include "inline-host.hpp"
#include "thread-host.hpp"
#include "plan.hpp"
#include "services/relay.hpp"
#include <array>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <latch>
#include <semaphore>
#include <cstdio>
#include <source_location>

namespace {
using namespace lc::platform;
using namespace std::chrono_literals;
static_assert(plan(8, false, Mode::exact, 3) == 0);
static_assert(plan(8, true, Mode::inlineOnly) == 0);
static_assert(plan(0, true, Mode::automatic) == 1);
static_assert(plan(1, true, Mode::automatic) == 1);
static_assert(plan(2, true, Mode::automatic) == 1);
static_assert(plan(5, true, Mode::automatic) == 3);
static_assert(plan(20, true, Mode::automatic) == 4);
static_assert(plan(1, true, Mode::exact, 8) == 1);
static_assert(plan(4, true, Mode::exact, 8) == 3);
static_assert(plan(8, true, Mode::exact, 0) == 0);
static_assert(place(std::array{2U, 1U, 1U}) == 1);

void check(bool ok, std::source_location location = std::source_location::current()) {
  if (!ok) {
    std::fprintf(stderr, "Platform contract failed at line %u\n", location.line());
    std::abort();
  }
}
using Data = std::vector<std::byte>;
Data message(unsigned op, Id id, std::uint64_t time = 0) {
  Data bytes{static_cast<std::byte>(op)};
  for (unsigned i = 0; i < 4; ++i)
    bytes.push_back(static_cast<std::byte>((id >> (8 * i)) & 255));
  if (op == 2)
    for (unsigned i = 0; i < 8; ++i)
      bytes.push_back(static_cast<std::byte>((time >> (8 * i)) & 255));
  return bytes;
}
Data payload(Data bytes) {
  bytes.erase(bytes.begin());
  return bytes;
}
constexpr std::array kinds{relay};
void inlineContract() {
  Time now = 1;
  InlineHost host(kinds, [&] { return now; }, 64);
  check(host.start(1) == 0);
  auto id = host.start(0);
  check(id != 0);
  std::vector<Data> answers;
  auto turn = [&] {
    host.turn();
    host.drain([&](Id source, Bytes bytes) {
      check(source == id);
      answers.emplace_back(bytes.begin(), bytes.end());
    });
  };
  // echo and errors
  auto echo = message(1, 42);
  check(host.post(id, echo));
  echo.clear();
  check(host.post(id, {}));
  check(host.post(id, Data{std::byte{2}}));
  check(host.post(id, message(9, 0)));
  turn();
  const Data error{std::byte{255}};
  check(answers == std::vector<Data>{payload(message(1, 42)), error, error, error});
  answers.clear();
  // equal deadlines and cancel
  for (auto key : {3U, 1U, 2U})
    check(host.post(id, message(2, key, 10)));
  check(host.post(id, message(2, 4, 5)));
  turn();
  check(answers.empty());
  now = 10;
  check(host.post(id, message(3, 1)));
  turn();
  check(answers ==
        std::vector<Data>{payload(message(2, 4, 5)), payload(message(2, 3, 10)), payload(message(2, 2, 10))});
  answers.clear();
  // burn
  check(host.post(id, message(4, 3)));
  turn();
  check(answers == std::vector<Data>{payload(message(1, 384054716))});
  answers.clear();
  // full input
  check(host.post(id, Data(64)));
  check(!host.post(id, {}));
  host.turn();
  // stop with waiting work
  check(host.post(id, message(1, 7)));
  host.stop(id);
  host.stop(id);
  check(!host.post(id, {}));
  turn();
  check(answers.empty() && host.start(0) > id);
}

// several lanes
void threads() {
  std::latch entered(1), release(1);
  std::counting_semaphore<> ready(0);
  std::atomic<Time> time = 1;
  std::atomic<bool> firstAnswer = true;
  ThreadHost host(kinds, 2,
                  {18, [&] { return time.load(); },
                   [&] {
                     // Hold the first lane in its notification, not in service code.
                     if (firstAnswer.exchange(false)) {
                       entered.count_down();
                       release.wait();
                     } else
                       ready.release();
                   }});
  auto first = host.start(0);
  auto second = host.start(0);
  auto third = host.start(0);
  check(host.post(first, {}));
  entered.wait();
  check(host.post(third, Data(18)));
  check(!host.post(third, {}));
  host.stop(third);
  host.stop(first);
  check(!host.post(first, {}));
  check(host.post(second, message(2, 7, 2)));
  time = 2;
  check(host.post(second, message(1, 8)));
  std::vector<Data> answers;
  while (answers.size() < 2) {
    check(ready.try_acquire_for(5s));
    host.drain([&](Id id, Bytes bytes) {
      check(id == second);
      answers.emplace_back(bytes.begin(), bytes.end());
    });
  }
  check(std::ranges::find(answers, payload(message(2, 7, 2))) != answers.end());
  check(std::ranges::find(answers, payload(message(1, 8))) != answers.end());
  release.count_down();
}
// destruction while busy
std::latch burning(1);
std::atomic<bool> finished = false;
struct Probe final : Service {
  void receive(Bytes bytes, Time now, Outbox& out) override {
    burning.count_down();
    relay()->receive(bytes, now, out);
    finished = true;
  }
};
void teardown() {
  constexpr std::array<Factory, 1> factories{
      [] -> std::unique_ptr<Service> { return std::make_unique<Probe>(); }};
  {
    ThreadHost host(factories, 1);
    check(host.post(host.start(0), message(4, 10000000)));
    burning.wait();
  }
  check(finished);
}
} // namespace
int main() {
  inlineContract();
  threads();
  teardown();
}
