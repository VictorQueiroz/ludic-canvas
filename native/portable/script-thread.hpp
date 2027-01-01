// An application on a thread of its own.
#pragma once
#include "engine.hpp"
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>

namespace lc {
/**
 * Owns the thread, and the thread owns the engine with everything of JavaScript. Other threads only leave
 * tasks, and never wait for one. So a script that is busy holds up nothing but itself.
 */
class ScriptThread {
public:
  using Task = std::function<void(Engine &)>;
  struct Options {
    /** Runs first, and can bind functions and load the application. An exception from it ends the thread. */
    Task open;
    /** Runs last, while the engine still exists. Nothing of JavaScript may outlive it. */
    Task close;
    /** Called on the script's thread when the engine is gone, with every error there was. */
    std::function<void(std::vector<std::string>)> ended;
  };
  explicit ScriptThread(Options options);
  ScriptThread(const ScriptThread &) = delete;
  ScriptThread &operator=(const ScriptThread &) = delete;
  /** Stops the script, interrupts it if it is busy, and waits for its end. */
  ~ScriptThread();

  // From any thread.
  /** False if the script has been told to stop, and the task will not run. */
  bool post(Task task);
  /** Ends the thread after the tasks that are waiting. */
  void stop();
  /** Makes a script that does not return throw, also one that is still to start. It needs bytecode with
   * `-emit-async-break-check`. */
  void interrupt();

private:
  void run();
  void work(Engine &engine);

  Options options_;
  std::mutex mutex_;
  std::condition_variable changed_;
  std::deque<Task> tasks_;
  bool stopped_ = false, interrupted_ = false;
  /** Set while there is an engine. */
  Engine *engine_ = nullptr;
  std::thread thread_;
};
} // namespace lc
