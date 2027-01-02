// The same promises on the caller's thread and on a thread of its own. The painter records what it is
// asked to draw, so this needs no graphics card.
#include "check.hpp"
#include "executor.hpp"

#include <atomic>
#include <cmath>
#include <tuple>

namespace {
using namespace lc::compositor;
using lc::DrawOp;
using lc::Refusal;
using lc::test::expect;
using lc::test::Writer;
using lc::engine::motion::Event;
using lc::engine::motion::Spec;
using lc::engine::motion::SpringSpec;

/** What a painter saw. Read it after `finish`, which orders the two threads. */
struct Log {
  struct Shown {
    double time;
    std::size_t commands, images;
    float x, y, opacity;
  };
  std::vector<Shown> shown;
  std::atomic<int> textures = 0;
  std::thread::id opened, drawn, closed;
  bool lose = false;
};

class Recorder final : public Painter {
public:
  explicit Recorder(Log &log) : log_(log) { log_.opened = std::this_thread::get_id(); }
  Recorder(const Recorder &) = delete;
  Recorder &operator=(const Recorder &) = delete;
  ~Recorder() override {
    // Every image must be freed while its context still exists.
    expect(log_.textures == 0);
    log_.closed = std::this_thread::get_id();
  }
  Image upload(const AddImage &image) override {
    if (image.pixels.size() != static_cast<std::size_t>(image.width) * static_cast<std::size_t>(image.height) * 4)
      return {};
    log_.textures++;
    return {new Texture{.name = image.id, .width = image.width, .height = image.height},
            [&log = log_](const Texture *texture) {
              log.textures--;
              std::default_delete<const Texture>()(texture);
            }};
  }
  bool draw(const Scene &scene, double now) override {
    log_.drawn = std::this_thread::get_id();
    log_.shown.push_back({now, scene.commands().size() / lc::commandStride, scene.images().size(),
                          scene.presented(1, Property::translateX).value_or(-1),
                          scene.presented(1, Property::translateY).value_or(-1),
                          scene.presented(1, Property::opacity).value_or(-1)});
    return !log_.lose;
  }
  bool capture(const Scene & /*scene*/, const Capture & /*capture*/) override { return !log_.lose; }
  bool sketch(const Scene & /*scene*/, double /*now*/) override { return !log_.lose; }

private:
  Log &log_;
};

struct Root {
  Log log;
  std::unique_ptr<Executor> executor;
  std::uint64_t sequence = 0, base = 0;
  double clock = 0;

  explicit Root(bool threaded) {
    const OpenPainter open = [this] { return std::make_unique<Recorder>(log); };
    if (threaded)
      executor = std::make_unique<ThreadExecutor>(open);
    else
      executor = std::make_unique<InlineExecutor>(open);
  }
  /** Commits at the current time, on top of the last commit unless it stands alone. */
  std::uint64_t commit(const Writer &frame, std::vector<Animation> animations = {},
                       std::vector<ScrollRegion> scrolls = {}, std::vector<std::uint32_t> images = {}) {
    Commit commit;
    commit.sequence = ++sequence;
    commit.base = base;
    commit.time = clock;
    commit.size = {100, 100, 100, 100};
    commit.commands = frame.data;
    commit.images = std::move(images);
    commit.animations = std::move(animations);
    commit.scrolls = std::move(scrolls);
    executor->post(std::move(commit));
    base = sequence;
    return sequence;
  }
  Log::Shown show(double time) {
    clock = time;
    executor->post(Present{time});
    executor->finish();
    expect(!log.shown.empty() && log.shown.back().time == time);
    return log.shown.back();
  }
  /** Drops the results so far. */
  void forget() const { std::ignore = results(); }
  [[nodiscard]] std::vector<Result> results() const {
    executor->finish();
    return executor->drain();
  }
};

Writer layer() { return Writer{}.open(1).rect(3).close(); }
Animation slide(double target, std::uint32_t id = 1) {
  return {.layer = 1,
          .property = Property::translateX,
          .target = target,
          .spec = Spec{SpringSpec{.response = 300, .dampingFraction = 1}},
          .from = 0,
          .id = id};
}
bool near(double a, double b, double by = 0.01) { return std::abs(a - b) <= by; }

/** A refused commit changes nothing, and neither does any commit built on it. */
void refusedCommits(Root &root) {
  root.commit(layer(), {slide(50)});
  const float before = root.show(100).x;
  root.forget();
  const auto bad = root.commit(Writer{}.reuse(1).reuse(9), {slide(900)});
  const auto late = root.commit(Writer{}.reuse(1), {slide(900)});
  expect(root.results() ==
         std::vector<Result>{Refused{bad, Refusal::unknownLayer}, Refused{late, Refusal::base}});
  // The good picture stays, and so does its motion.
  const auto shown = root.show(200);
  expect(shown.commands == 3 && shown.x > before && shown.x < 50);
  // A full frame starts again. Layers that are still there keep moving.
  root.base = 0;
  const auto full = root.commit(layer().rect(8));
  expect(root.results() == std::vector<Result>{Accepted{full}});
  expect(root.show(200).commands == 4 && root.show(200).x == shown.x);
  root.commit(Writer{}.reuse(1));
  expect(root.show(200).commands == 3);
  // Motion and regions are checked before the picture changes.
  root.forget();
  root.commit(Writer{}.reuse(1).rect(1).rect(2), {{.layer = 7, .spec = Spec{SpringSpec{}}}});
  root.base = root.sequence - 1;
  root.commit(Writer{}.reuse(1).rect(1).rect(2), {}, {{.layer = 7, .limit = 10}});
  expect(root.results() == std::vector<Result>{Refused{root.sequence - 1, Refusal::motion},
                                               Refused{root.sequence, Refusal::scroll}});
  expect(root.show(200).commands == 3);
}

/** Motion retargets without a jump and reports its course. */
void springs(Root &root) {
  root.commit(layer(), {slide(100, 1)});
  const float middle = root.show(80).x;
  expect(middle > 0 && middle < 100);
  root.commit(Writer{}.reuse(1), {slide(-100, 2)});
  expect(root.show(80).x == middle);
  // It still had speed to the right.
  expect(root.show(84).x > middle);
  expect(root.show(5000).x == -100);
  std::vector<std::pair<std::uint32_t, Event::Phase>> course;
  for (const auto &result : root.results())
    if (const auto *moved = std::get_if<Moved>(&result)) {
      expect(moved->layer == 1 && moved->property == Property::translateX);
      course.emplace_back(moved->id, moved->phase);
    }
  expect(course == std::vector<std::pair<std::uint32_t, Event::Phase>>{
                       {1, Event::started}, {1, Event::interrupted}, {2, Event::started}, {2, Event::completed}});
  // The end value holds until a change without motion gives the property back to its layer.
  root.commit(Writer{}.reuse(1));
  expect(root.show(5001).x == -100);
  root.commit(Writer{}.reuse(1), {{.layer = 1, .property = Property::translateX}});
  expect(root.show(5002).x == 0);
  // Motion ends with its layer, even if the id comes back.
  root.commit(Writer{}.reuse(1), {slide(100, 3)});
  root.commit(Writer{}.rect(1));
  root.commit(layer());
  expect(root.show(5100).x == 0);
}

void reducedMotion(Root &root) {
  auto jump = slide(60);
  jump.instantWhenReduced = true;
  root.executor->post(ReduceMotion{.enabled = true, .time = 0});
  root.commit(layer(), {jump}, {{.layer = 1, .limit = 500}});
  root.executor->post(ScrollBy{.layer = 1, .distance = 20, .time = 0});
  root.executor->post(Fling{.layer = 1, .velocity = 900, .time = 0});
  const auto shown = root.show(0);
  expect(shown.x == 60 && shown.y == -20);
  expect(root.show(1000).y == -20);
}

/** An offset stays in its range, whatever the speed, start or frame times. */
void scrolling(Root &root) {
  const std::vector<ScrollRegion> region{{.layer = 1, .limit = 100}};
  root.commit(layer(), {}, region);
  double now = 0;
  for (const double from : {0.0, 50.0, 100.0})
    for (const double velocity : {-1000.0, 0.0, 1000.0})
      for (const double again : {0.0, 30.0}) {
        root.executor->post(ScrollTo{.layer = 1, .offset = from, .time = now});
        root.executor->post(Fling{.layer = 1, .velocity = velocity, .time = now});
        root.show(now + again);
        root.executor->post(Fling{.layer = 1, .velocity = velocity, .time = now + again});
        const double rest = -root.show(now += 10'000).y;
        expect(rest >= -0.01 && rest <= 100.01);
      }
  // The same coast shows the same offset however many frames came before.
  const auto coast = [&](int frames) {
    root.executor->post(ScrollTo{.layer = 1, .offset = 0, .time = now});
    root.executor->post(Fling{.layer = 1, .velocity = 700, .time = now});
    for (int frame = 1; frame < frames; frame++)
      root.show(now + (400.0 * frame / frames));
    const double at = -root.show(now + 400).y;
    now += 10'000;
    return at;
  };
  const double once = coast(1);
  expect(once > 100 && once == coast(7) && once == coast(40));
  // Less content: the region springs back to its new end.
  root.executor->post(ScrollTo{.layer = 1, .offset = 90, .time = now});
  root.show(now);
  root.forget();
  const auto shrunk = root.commit(Writer{}.reuse(1), {}, {{.layer = 1, .limit = 40}});
  expect(root.results() == std::vector<Result>{Accepted{shrunk}, Scrolled{1, Axis::y, 90, 0, now, true}});
  expect(near(-root.show(now).y, 90));
  expect(near(-root.show(now + 5000).y, 40));
  const auto results = root.results();
  const auto *rest = results.empty() ? nullptr : std::get_if<Scrolled>(&results.back());
  expect(rest != nullptr && !rest->moving && near(rest->offset, 40));
  // A commit can be the first to see that a region came to rest. Without news, it says nothing.
  root.executor->post(Fling{.layer = 1, .velocity = -50, .time = now + 5000});
  root.forget();
  root.clock = now + 20'000;
  const std::vector<ScrollRegion> same{{.layer = 1, .limit = 40}};
  const auto seen = root.commit(Writer{}.reuse(1), {}, same);
  const auto news = root.results();
  expect(news.size() == 2 && news.front() == Result{Accepted{seen}});
  const auto *settled = news.empty() ? nullptr : std::get_if<Scrolled>(&news.back());
  expect(settled != nullptr && !settled->moving && settled->time == now + 20'000);
  const auto quiet = root.commit(Writer{}.reuse(1), {}, same);
  expect(root.results() == std::vector<Result>{Accepted{quiet}});
  now += 20'000;
  // A region that left the picture takes no input.
  root.commit(Writer{}.reuse(1));
  root.executor->post(ScrollBy{.layer = 1, .distance = 5, .time = now + 5000});
  expect(root.show(now + 5000).y == 0);
}

AddImage pixel(std::uint32_t id) { return {.id = id, .width = 1, .height = 1, .pixels = {1, 2, 3, 4}}; }

/** An image lives while a waiting or shown picture needs it, and no longer. */
void images(Root &root) {
  root.executor->post(pixel(5));
  root.commit(Writer{}.open(1).image(0).close(), {}, {}, {5});
  root.executor->post(ReleaseImage{5});
  root.commit(Writer{}.reuse(1));
  expect(root.show(0).images == 1 && root.log.textures == 1);
  root.forget();
  const auto late = root.commit(Writer{}.image(0), {}, {}, {5});
  expect(root.results() == std::vector<Result>{Refused{late, Refusal::unknownImage}});
  expect(root.show(0).images == 1);
  root.base = 0;
  root.commit(Writer{}.rect(1));
  root.executor->finish();
  expect(root.log.textures == 0);
  // One that does not fit is refused with the commit that needs it.
  root.executor->post(AddImage{.id = 6, .width = 9, .height = 9, .pixels = {}});
  root.forget();
  const auto missing = root.commit(Writer{}.image(0), {}, {}, {6});
  expect(root.results() == std::vector<Result>{Refused{missing, Refusal::unknownImage}});
  root.executor->post(pixel(7));
  root.executor->finish();
  expect(root.log.textures == 1);
}

void lostContext(Root &root) {
  root.executor->post(pixel(5));
  root.commit(Writer{}.open(1).image(0).close(), {slide(5)}, {}, {5});
  root.forget();
  root.log.lose = true;
  root.executor->post(Present{0});
  expect(root.results() == std::vector<Result>{Failed{}});
  expect(root.log.textures == 0);
  const auto after = root.commit(layer());
  expect(root.results() == std::vector<Result>{Refused{after, Refusal::failed}});
}

void everywhere(const std::function<void(Root &)> &test) {
  for (const bool threaded : {false, true}) {
    Root root(threaded);
    test(root);
    root.executor->finish();
    const bool own = root.log.opened != std::this_thread::get_id();
    root.executor.reset();
    expect(own == threaded && root.log.closed == root.log.opened);
    if (!root.log.shown.empty())
      expect(root.log.drawn == root.log.opened);
  }
}

double now() {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

/** With an interval, motion needs nothing from the thread that started it, and ends by itself. That also holds when
 * no display answers. */
void paced(const std::function<void()> &ask) {
  Log log;
  std::mutex mutex;
  std::condition_variable changed;
  bool completed = false;
  std::unique_ptr<ThreadExecutor> executor;
  const auto notify = [&] {
    const std::scoped_lock lock(mutex);
    completed = true;
    changed.notify_one();
  };
  executor = std::make_unique<ThreadExecutor>(
      [&log] { return std::make_unique<Recorder>(log); },
      ThreadOptions{.notify = notify, .interval = std::chrono::milliseconds(4), .clock = now, .ask = ask});
  Commit commit;
  commit.sequence = 1;
  commit.time = now();
  commit.commands = layer().data;
  commit.animations = {slide(50)};
  executor->post(std::move(commit));
  for (bool done = false; !done;) {
    std::unique_lock lock(mutex);
    // A limit only for a failing build: the spring itself takes under a second.
    if (!changed.wait_for(lock, std::chrono::seconds(20), [&] { return completed; })) {
      expect(false);
      break;
    }
    completed = false;
    lock.unlock();
    for (const auto &result : executor->drain())
      if (const auto *moved = std::get_if<Moved>(&result))
        done |= moved->phase == Event::completed;
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(20));
  executor.reset();
  expect(log.shown.size() > 3 && log.shown.back().x == 50);
  // At rest, it stops drawing. The picture after the last change may already have been the last.
  expect(log.shown.size() < 3 || log.shown[log.shown.size() - 3].x != 50);
}

/** Input can come from other threads, in any mix with commits. */
void manyThreads() {
  constexpr int count = 400;
  Root root(true);
  root.commit(layer(), {}, {{.layer = 1, .limit = 1e6}});
  std::vector<std::thread> threads;
  threads.reserve(3);
  for (int thread = 0; thread < 3; thread++)
    threads.emplace_back([&root] {
      for (int step = 0; step < count; step++) {
        root.executor->post(ScrollBy{.layer = 1, .distance = 1, .time = 0});
        if (step % 50 == 0)
          root.executor->finish();
      }
    });
  std::size_t accepted = 0;
  const auto gather = [&] {
    for (const auto &result : root.executor->drain())
      accepted += std::holds_alternative<Accepted>(result) ? 1 : 0;
  };
  for (int step = 1; step < count; step++) {
    root.commit(Writer{}.reuse(1), {}, {{.layer = 1, .limit = 1e6}});
    root.executor->post(Present{0});
    gather();
  }
  for (auto &thread : threads)
    thread.join();
  expect(root.show(0).y == -3 * count);
  gather();
  expect(accepted == count);
}

/** Each refresh of the display brings one picture, and is asked for before the picture is drawn. None is asked for
 * at rest. */
void followed() {
  Log log;
  std::mutex mutex;
  std::condition_variable changed;
  std::size_t asked = 0;
  // How many pictures there were at each question. Written and read in turns, which `asked` orders.
  std::vector<std::size_t> drawn;
  const auto ask = [&] {
    const std::scoped_lock lock(mutex);
    drawn.push_back(log.shown.size());
    asked++;
    changed.notify_one();
  };
  // A wait that only a failing build reaches.
  constexpr std::chrono::seconds limit{20};
  ThreadExecutor executor([&log] { return std::make_unique<Recorder>(log); },
                          ThreadOptions{.interval = limit, .clock = now, .ask = ask});
  std::uint32_t image = 10;
  // Returns after the picture that an earlier refresh has brought.
  const auto settle = [&] {
    executor.post(pixel(image++));
    executor.finish();
  };
  Commit commit;
  commit.sequence = 1;
  commit.time = now();
  commit.commands = layer().data;
  commit.animations = {slide(50)};
  executor.post(std::move(commit));
  // The first picture after a rest comes at once.
  for (std::size_t count = 1; count <= 5; count++) {
    {
      std::unique_lock lock(mutex);
      expect(changed.wait_for(lock, limit / 2, [&] { return asked >= count; }));
    }
    settle();
    const std::scoped_lock lock(mutex);
    expect(log.shown.size() == count && asked == count && drawn.back() == count - 1);
    executor.refreshed();
  }
  // The spring has ended by then.
  std::this_thread::sleep_for(std::chrono::seconds(1));
  std::size_t before = 0;
  for (int turn = 0; turn < 4; turn++) {
    settle();
    {
      const std::scoped_lock lock(mutex);
      before = asked;
    }
    executor.refreshed();
  }
  settle();
  {
    const std::scoped_lock lock(mutex);
    expect(asked == before && log.shown.back().x == 50);
  }
  // The display is still ready. What changes now does not wait for its next refresh, but what comes after it does.
  const auto shown = log.shown.size();
  for (const std::uint64_t sequence : {2, 3}) {
    Commit next;
    next.sequence = sequence;
    next.time = now();
    next.commands = layer().rect(8).data;
    executor.post(std::move(next));
    settle();
    expect(log.shown.size() == shown + 1);
  }
}

/** Destroying an executor ends its thread at once, with messages still waiting. */
void teardown() {
  for (int turn = 0; turn < 50; turn++) {
    Root root(true);
    root.executor->post(pixel(5));
    for (int step = 0; step < turn; step++)
      root.commit(Writer{}.image(0), {}, {}, {5});
  }
  ThreadExecutor broken([] { return std::unique_ptr<Painter>{}; });
  Commit commit;
  commit.sequence = 1;
  broken.post(std::move(commit));
  broken.finish();
  expect(broken.drain() == std::vector<Result>{Failed{}, Refused{1, Refusal::failed}});
}
} // namespace

int main() {
  for (const auto &test : {refusedCommits, springs, reducedMotion, scrolling, images, lostContext})
    everywhere(test);
  paced(nullptr);
  paced([] {});
  followed();
  manyThreads();
  teardown();
  if (lc::test::failures == 0)
    std::puts("Executor contract passed.");
  return lc::test::failures == 0 ? 0 : 1;
}
