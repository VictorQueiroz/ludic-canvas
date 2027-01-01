// An application's thread: its order, its timers, and its end, also of a script that never returns.
#include "script-thread.hpp"
#include <atomic>
#include <iostream>

using namespace lc;

static int failures = 0;
static void check(bool passed, const char *message) {
  if (!passed) {
    ++failures;
    std::cerr << "FAIL: " << message << '\n';
  }
}

/** What the thread said at its end. */
struct End {
  std::mutex mutex;
  std::condition_variable changed;
  bool done = false;
  std::thread::id thread;
  std::vector<std::string> errors;
  auto handler() {
    return [this](std::vector<std::string> all) {
      const std::scoped_lock lock(mutex);
      errors = std::move(all);
      thread = std::this_thread::get_id();
      done = true;
      changed.notify_one();
    };
  }
  /** The limit is only for a failing build. */
  bool wait() {
    std::unique_lock lock(mutex);
    return changed.wait_for(lock, std::chrono::seconds(20), [this] { return done; });
  }
};
static double number(Engine &engine, const char *name) {
  auto &rt = engine.runtime();
  return rt.global().getProperty(rt, name).asNumber();
}

/** Tasks of many threads run one at a time, between timers, on the script's own thread. */
static void order() {
  End end;
  std::atomic<double> count = 0, ticks = 0;
  std::shared_ptr<jsi::Function> add;
  ScriptThread script({.open = [&](Engine &engine) {
                         engine.evaluate("var count = 0, ticks = 0; setInterval(() => ticks++, 1);"
                                         "function add() { count++; }",
                                         "order.js");
                         auto &rt = engine.runtime();
                         add = std::make_shared<jsi::Function>(rt.global().getPropertyAsFunction(rt, "add"));
                       },
                       .close = [&](Engine &) { add.reset(); },
                       .ended = end.handler()});
  std::vector<std::thread> threads;
  threads.reserve(4);
  for (int i = 0; i < 4; i++)
    threads.emplace_back([&] {
      for (int step = 0; step < 250; step++)
        script.post([&](Engine &engine) { add->call(engine.runtime()); });
    });
  for (auto &thread : threads)
    thread.join();
  // A timer fires although nobody posts anything.
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  script.post([&](Engine &engine) {
    count = number(engine, "count");
    ticks = number(engine, "ticks");
  });
  script.stop();
  check(end.wait(), "the thread ends when told to");
  check(count == 1000, "every task ran before the end");
  check(ticks > 3, "timers run while nothing else happens");
  check(end.errors.empty() && end.thread != std::this_thread::get_id(), "a clean end, on its own thread");
  check(!script.post([](Engine &) {}), "no task is taken after the end");
}

static void failure() {
  {
    End end;
    bool closed = false;
    const ScriptThread script({.open = [](Engine &engine) { engine.evaluate("throw new Error('at start')", "a.js"); },
                               .close = [&](Engine &) { closed = true; },
                               .ended = end.handler()});
    check(end.wait() && closed && end.errors.size() == 1, "a failed start ends the thread and still closes");
  }
  End end;
  std::atomic<double> after = 0;
  ScriptThread script({.open = [](Engine &engine) { engine.evaluate("var value = 1", "b.js"); },
                       .close = nullptr,
                       .ended = end.handler()});
  script.post([](Engine &engine) { engine.evaluate("throw new Error('later')", "c.js"); });
  script.post([&](Engine &engine) { after = number(engine, "value"); });
  script.stop();
  check(end.wait() && after == 1 && end.errors.size() == 1, "an error in one task leaves the others");
}

/** A script that is stuck can be ended, and this thread is never stuck with it. */
static void stuck() {
  End end;
  std::atomic<bool> started = false;
  ScriptThread script({.open = nullptr, .close = nullptr, .ended = end.handler()});
  script.post([&](Engine &engine) {
    started = true;
    engine.evaluate("try { while (true) {} } catch (error) {}", "stuck.js");
  });
  while (!started)
    std::this_thread::yield();
  const auto before = std::chrono::steady_clock::now();
  script.post([](Engine &) {});
  script.stop();
  check(std::chrono::steady_clock::now() - before < std::chrono::seconds(1), "nobody waits for a busy script");
  std::this_thread::sleep_for(std::chrono::milliseconds(50));
  {
    const std::scoped_lock lock(end.mutex);
    check(!end.done, "the script is still busy");
  }
  script.interrupt();
  check(end.wait() && end.errors.size() == 1, "an interrupted script ends, and that is an error");
}

/** Destroying it at once is usually before there is an engine, and the script still must not hold it up. */
static void stuckAtStart() {
  for (int turn = 0; turn < 10; turn++) {
    End end;
    {
      const ScriptThread script({.open = [](Engine &engine) { engine.evaluate("while (true) {}", "start.js"); },
                                 .close = nullptr,
                                 .ended = end.handler()});
    }
    check(end.done && end.errors.size() == 1, "a script that is stuck at its start ends with its owner");
  }
}

static void teardown() {
  for (int turn = 0; turn < 30; turn++) {
    End end;
    {
      ScriptThread script({.open = [](Engine &engine) { engine.evaluate("setInterval(() => {}, 1)", "t.js"); },
                           .close = nullptr,
                           .ended = end.handler()});
      for (int i = 0; i < turn; i++)
        script.post([](Engine &engine) { engine.evaluate("1", "t.js"); });
    }
    check(end.done, "destroying it waits for its end");
  }
}

int main() {
  try {
    order();
    failure();
    stuck();
    stuckAtStart();
    teardown();
  } catch (const std::exception &error) {
    check(false, error.what());
  }
  if (failures == 0)
    std::cout << "Script thread: order, timers, errors, interruption and teardown passed.\n";
  return failures == 0 ? 0 : 1;
}
