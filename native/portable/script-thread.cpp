#include "script-thread.hpp"
#include <iostream>
#include <utility>

namespace lc {
ScriptThread::ScriptThread(Options options) : options_(std::move(options)), thread_([this] { run(); }) {}

ScriptThread::~ScriptThread() {
  stop();
  interrupt();
  thread_.join();
}

bool ScriptThread::post(Task task) {
  {
    const std::scoped_lock lock(mutex_);
    if (stopped_)
      return false;
    tasks_.push_back(std::move(task));
  }
  changed_.notify_one();
  return true;
}

void ScriptThread::stop() {
  {
    const std::scoped_lock lock(mutex_);
    stopped_ = true;
  }
  changed_.notify_one();
}

void ScriptThread::interrupt() {
  const std::scoped_lock lock(mutex_);
  interrupted_ = true;
  if (engine_ != nullptr)
    engine_->interrupt();
}

void ScriptThread::work(Engine &engine) {
  const auto report = [&](const std::exception &error) {
    engine.errors.emplace_back(error.what());
    std::cerr << error.what() << '\n';
  };
  std::unique_lock lock(mutex_);
  while (true) {
    // Timers have their turn even while input keeps coming.
    auto tasks = std::exchange(tasks_, {});
    lock.unlock();
    for (; !tasks.empty(); tasks.pop_front())
      try {
        tasks.front()(engine);
      } catch (const std::exception &error) {
        report(error);
      }
    lock.lock();
    if (stopped_) {
      if (tasks_.empty())
        return;
      continue;
    }
    lock.unlock();
    try {
      engine.pump();
    } catch (const std::exception &error) {
      report(error);
    }
    const auto wait = engine.untilTimer();
    lock.lock();
    const auto ready = [this] { return stopped_ || !tasks_.empty(); };
    if (wait)
      changed_.wait_for(lock, std::chrono::duration<double, std::milli>(*wait), ready);
    else
      changed_.wait(lock, ready);
  }
}

void ScriptThread::run() {
  std::vector<std::string> errors;
  try {
    Engine engine;
    {
      const std::scoped_lock lock(mutex_);
      engine_ = &engine;
      // Nobody asks again if it was too early.
      if (interrupted_)
        engine.interrupt();
    }
    const auto attempt = [&](const Task &task) {
      try {
        if (task)
          task(engine);
        return true;
      } catch (const std::exception &error) {
        engine.errors.emplace_back(error.what());
        std::cerr << error.what() << '\n';
        return false;
      }
    };
    if (attempt(options_.open))
      work(engine);
    {
      const std::scoped_lock lock(mutex_);
      stopped_ = true;
      engine_ = nullptr;
    }
    // Tasks can hold functions of the script.
    std::exchange(tasks_, {}).clear();
    attempt(options_.close);
    options_.open = nullptr;
    options_.close = nullptr;
    engine.shutdown();
    errors = engine.errors;
  } catch (const std::exception &error) {
    errors.emplace_back(error.what());
  }
  if (options_.ended)
    options_.ended(std::move(errors));
}
} // namespace lc
