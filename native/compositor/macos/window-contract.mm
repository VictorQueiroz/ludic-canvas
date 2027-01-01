// The compositor's thread in a macOS program, and its pictures for Core Animation. No window appears.
//
//   window-contract [EGL library] [OpenGL ES library]
#include "../check.hpp"
#include "display-executor.hpp"
#include "layer-surface.hpp"
#include "window-root.hpp"

#include <atomic>
#include <chrono>
#include <cmath>

namespace {
using namespace lc::compositor;
using lc::DrawOp;
using lc::test::expect;
using lc::test::Writer;
using lc::engine::motion::Event;
using lc::engine::motion::Spec;
using lc::engine::motion::SpringSpec;

double now() {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

struct Log {
  std::atomic<int> drawn = 0, open = 0;
  std::atomic<float> x = 0;
  std::atomic<double> latest = 0;
  std::atomic<bool> ordered = true;
  /** Read these after the executor is gone. */
  std::thread::id opened, closed;
};

class Recorder final : public Painter {
public:
  explicit Recorder(Log &log) : log_(log) {
    log_.open++;
    log_.opened = std::this_thread::get_id();
  }
  Recorder(const Recorder &) = delete;
  Recorder &operator=(const Recorder &) = delete;
  ~Recorder() override {
    log_.closed = std::this_thread::get_id();
    log_.open--;
  }
  Image upload(const AddImage &) override { return {}; }
  bool draw(const Scene &scene, double time) override {
    if (time < log_.latest)
      log_.ordered = false;
    log_.latest = time;
    log_.x = scene.presented(1, Property::translateX).value_or(-1);
    log_.drawn++;
    return true;
  }
  bool capture(const Scene & /*scene*/, const Capture & /*capture*/) override { return true; }
  bool sketch(const Scene & /*scene*/, double /*now*/) override { return true; }

private:
  Log &log_;
};

Commit commit(std::uint64_t sequence, const Writer &frame, std::vector<Animation> animations = {}) {
  Commit commit;
  commit.sequence = sequence;
  commit.time = now();
  commit.size = {.width = 100, .height = 100, .pixelWidth = 100, .pixelHeight = 100};
  commit.commands = frame.data;
  commit.animations = std::move(animations);
  return commit;
}
Animation slide() {
  return {.layer = 1,
          .property = Property::translateX,
          .target = 50,
          .spec = Spec{SpringSpec{.response = 300, .dampingFraction = 1}},
          .from = 0,
          .id = 1};
}
Writer layer() { return Writer{}.open(1).rect(3).close(); }

std::unique_ptr<DisplayExecutor> start(NSView *view, Log &log, std::function<void()> notify = nullptr) {
  return std::make_unique<DisplayExecutor>(
      view, [&log] { return std::make_unique<Recorder>(log); },
      DisplayOptions{.notify = std::move(notify), .clock = now});
}

/** Motion runs to its end while the view's thread does nothing but wait, and then the drawing stops. */
void blockedView(NSView *view) {
  Log log;
  std::mutex mutex;
  std::condition_variable changed;
  bool news = false;
  auto executor = start(view, log, [&] {
    const std::scoped_lock lock(mutex);
    news = true;
    changed.notify_one();
  });
  executor->post(commit(1, layer(), {slide()}));
  std::vector<Result> results;
  const auto completed = [&] {
    return std::ranges::any_of(results, [](const Result &result) {
      const auto *moved = std::get_if<Moved>(&result);
      return moved != nullptr && moved->phase == Event::completed;
    });
  };
  while (!completed()) {
    std::unique_lock lock(mutex);
    // A limit only for a failing build: the spring itself takes under a second.
    if (!changed.wait_for(lock, std::chrono::seconds(20), [&] { return news; })) {
      expect(false);
      break;
    }
    news = false;
    lock.unlock();
    std::ranges::move(executor->drain(), std::back_inserter(results));
  }
  expect(!results.empty() && results.front() == Result{Accepted{1}});
  // At rest, nothing asks for another picture. One may still have been on its way.
  std::this_thread::sleep_for(std::chrono::milliseconds(600));
  const int rested = log.drawn;
  std::this_thread::sleep_for(std::chrono::milliseconds(600));
  expect(log.drawn == rested && log.x == 50 && log.ordered);
  // A new picture wakes it.
  executor->post(commit(2, layer().rect(8)));
  for (int wait = 0; wait < 2000 && log.drawn == rested; wait++)
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  expect(log.drawn > rested);
  executor.reset();
  expect(log.open == 0 && log.opened == log.closed && log.opened != std::this_thread::get_id());
}

/** Each root has a thread of its own, and input can come from any other. */
void severalRoots(NSView *view) {
  constexpr int count = 200;
  std::array<Log, 2> logs;
  std::array<std::unique_ptr<DisplayExecutor>, 2> roots;
  for (std::size_t root = 0; root < roots.size(); root++) {
    roots.at(root) = start(view, logs.at(root));
    auto first = commit(1, layer());
    first.scrolls = {{.layer = 1, .limit = 1e6}};
    roots.at(root)->post(std::move(first));
  }
  std::vector<std::thread> threads;
  threads.reserve(2);
  for (int thread = 0; thread < 2; thread++)
    threads.emplace_back([&roots] {
      for (int step = 0; step < count; step++)
        for (const auto &root : roots) {
          root->post(ScrollBy{.layer = 1, .distance = 1, .time = now()});
          if (step % 50 == 0)
            root->finish();
        }
    });
  for (auto &thread : threads)
    thread.join();
  for (const auto &root : roots) {
    root->finish();
    double offset = 0;
    for (const auto &result : root->drain())
      if (const auto *scrolled = std::get_if<Scrolled>(&result))
        offset = scrolled->offset;
    expect(offset == 2 * count);
  }
  // One root ends while the other goes on.
  roots.front().reset();
  roots.back()->post(commit(2, layer()));
  roots.back()->finish();
  expect(logs.front().open == 0 && logs.back().open == 1);
  roots.back().reset();
  expect(logs.back().open == 0 && logs.front().opened != logs.back().opened);
}

/** Destroying it ends its thread at once: before it opened, with messages waiting, or during motion. */
void teardown(NSView *view) {
  for (int turn = 0; turn < 50; turn++) {
    Log log;
    auto executor = start(view, log);
    for (int step = 1; step <= turn; step++)
      executor->post(commit(static_cast<std::uint64_t>(step), layer(), {slide()}));
    if (turn % 3 == 0)
      executor->finish();
    executor.reset();
    expect(log.open == 0);
  }
}

using Color = std::array<std::uint8_t, 4>;
Color pixel(IOSurfaceRef picture, std::size_t x, std::size_t y) {
  IOSurfaceLock(picture, kIOSurfaceLockReadOnly, nullptr);
  const std::span bytes(static_cast<const std::uint8_t *>(IOSurfaceGetBaseAddress(picture)),
                        IOSurfaceGetBytesPerRow(picture) * IOSurfaceGetHeight(picture));
  Color color{};
  std::ranges::copy(bytes.subspan((y * IOSurfaceGetBytesPerRow(picture)) + (x * 4), 4), color.begin());
  IOSurfaceUnlock(picture, kIOSurfaceLockReadOnly, nullptr);
  return color;
}

/** Every picture is finished when it is shown, and stays as it is while somebody uses it. */
void pictures(const std::string &egl, const std::string &gles) {
  std::vector<IOSurfaceRef> shown;
  auto surface = LayerSurface::open(egl, gles, [&shown](IOSurfaceRef picture) { shown.push_back(picture); });
  expect(surface != nullptr);
  if (!surface)
    return;
  gl::Functions functions;
  const bool complete =
      gl::load(functions, [surface = surface.get()](const char *name) { return surface->find(name); });
  expect(complete);
  if (!complete)
    return;
  Compositor compositor(GlPainter::create(std::move(surface), functions));
  const auto show = [&](std::uint64_t sequence, std::initializer_list<float> rect, int width = 20) {
    auto next = commit(sequence, Writer{}.write(DrawOp::rect, rect));
    next.size = {.width = static_cast<float>(width), .height = 10, .pixelWidth = width, .pixelHeight = 10};
    compositor.receive(std::move(next));
    compositor.receive(Present{0});
  };
  constexpr Color clear{0, 0, 0, 0}, red{0, 0, 255, 255}, blue{255, 0, 0, 255};
  // The upper left quarter. An IOSurface from OpenGL starts with the lowest row.
  show(1, {0, 0, 10, 5, 1, 0, 0, 1});
  expect(shown.size() == 1);
  if (shown.size() != 1)
    return;
  auto *const first = shown.front();
  expect(pixel(first, 4, 7) == red && pixel(first, 4, 2) == clear && pixel(first, 15, 7) == clear);
  // As the window server does with a picture on screen.
  CFRetain(first);
  IOSurfaceIncrementUseCount(first);
  for (std::uint64_t sequence = 2; sequence < 8; sequence++) {
    show(sequence, {0, 0, 10, 5, 0, 0, 1, 1});
    expect(shown.back() != first && pixel(shown.back(), 4, 7) == blue);
  }
  expect(pixel(first, 4, 7) == red);
  // Another size needs other surfaces, and the one in use outlives them.
  show(8, {0, 0, 10, 5, 0, 0, 1, 1}, 30);
  expect(IOSurfaceGetWidth(shown.back()) == 30 && pixel(shown.back(), 4, 7) == blue);
  expect(pixel(first, 4, 7) == red);
  IOSurfaceDecrementUseCount(first);
  CFRelease(first);
  // Somebody who falls behind and holds many pictures keeps every one of them.
  std::vector<IOSurfaceRef> held;
  for (std::uint64_t sequence = 9; sequence < 17; sequence++) {
    const auto blueness = static_cast<float>(sequence - 9) / 15;
    show(sequence, {0, 0, 10, 5, 1, 0, blueness, 1}, 30);
    held.push_back(shown.back());
    CFRetain(held.back());
    IOSurfaceIncrementUseCount(held.back());
  }
  for (std::size_t index = 0; index < held.size(); index++) {
    expect(pixel(held[index], 4, 7) == Color{static_cast<std::uint8_t>(index * 17), 0, 255, 255});
    IOSurfaceDecrementUseCount(held[index]);
    CFRelease(held[index]);
  }
  expect(compositor.drain().size() == 16);
}
/** Waits for the other threads, while this one handles no events. */
bool soon(const std::function<bool()> &done) {
  for (int wait = 0; wait < 400 && !done(); wait++)
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  return done();
}
double shift(NSView *view) {
  [CATransaction flush];
  return view.layer.sublayerTransform.m42;
}
NSEvent *wheel(int down, CGEventFlags flags = 0) {
  CGEventRef event = CGEventCreateScrollWheelEvent(nullptr, kCGScrollEventUnitPixel, 1, down);
  CGEventSetFlags(event, flags);
  NSEvent *result = [NSEvent eventWithCGEvent:event];
  CFRelease(event);
  return result;
}

/** A root scrolls by itself, and its text field and scrollbar move with the picture. */
void scrolledField(const std::string &egl, const std::string &gles) {
  // Twice as large in pixels as in points, as on most screens of a Mac.
  constexpr double scale = 2;
  NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
  view.wantsLayer = YES;
  NSView *host = [[NSView alloc] initWithFrame:view.bounds];
  host.wantsLayer = YES;
  [view addSubview:host];
  NSView *field = [[NSView alloc] initWithFrame:NSZeroRect];
  [host addSubview:field];
  WindowRoot root(view, {.egl = egl, .gles = gles, .clock = now});
  root.scale(scale);
  const auto picture = [&](std::uint64_t sequence) {
    auto next = commit(sequence, layer());
    next.size = {.width = 200, .height = 200, .pixelWidth = 200, .pixelHeight = 200};
    next.scrolls = {{.layer = 1, .limit = 200}};
    root.send(std::move(next));
  };
  double offset = 0;
  const auto scrolledTo = [&](double wanted) {
    return soon([&] {
      for (const auto &result : root.drain()) {
        expect(!std::holds_alternative<Failed>(result) && !std::holds_alternative<Refused>(result));
        if (const auto *scrolled = std::get_if<Scrolled>(&result))
          offset = scrolled->offset;
      }
      return offset == wanted;
    });
  };
  // Nothing shows yet, so the field lies where its view was told.
  const FieldView given{.host = host,
                        .field = field,
                        .viewport = view.bounds,
                        .frame = NSMakeRect(14, 44, 60, 20),
                        .origin = NSMakePoint(10, 40)};
  root.hold(7, given);
  expect(NSEqualRects(field.frame, given.frame));
  root.place(1, {{.key = 7, .layer = 1, .x = 10, .y = 50}});
  root.regions({{.layer = 1, .viewport = NSMakeRect(0, 0, 100, 100), .content = 200}});
  expect(!root.wheel(NSMakePoint(5, 5), wheel(-10)));
  picture(1);
  // This thread does nothing, and still the field follows.
  expect(soon([&] { return shift(host) == 10; }));
  expect(root.wheel(NSMakePoint(5, 5), wheel(-30)));
  expect(!root.wheel(NSMakePoint(105, 5), wheel(-30)) &&
         !root.wheel(NSMakePoint(5, 5), wheel(-30, kCGEventFlagMaskControl)));
  expect(scrolledTo(60) && soon([&] { return shift(host) == -20; }));
  expect(NSEqualRects(field.frame, given.frame));
  // Once it can, it gives the field the frame that shows.
  [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.3]];
  expect(shift(host) == 0 && NSEqualRects(field.frame, NSMakeRect(14, 24, 60, 20)));
  // An application that is late does not move it back.
  root.hold(7, given);
  expect(shift(host) == 0 && NSEqualRects(field.frame, NSMakeRect(14, 24, 60, 20)));
  // A place waits for its picture.
  root.place(2, {{.key = 7, .layer = 1, .x = 10, .y = 70}});
  root.send(ScrollBy{.layer = 1, .distance = 2, .time = now()});
  expect(scrolledTo(62) && soon([&] { return shift(host) == -1; }));
  picture(2);
  expect(soon([&] { return shift(host) == 19; }));
  // The scrollbar shows after scrolling, and can then be held.
  expect(!root.press(NSMakePoint(50, 50)) && !root.drag(NSMakePoint(95, 100)));
  expect(root.press(NSMakePoint(95, 40)) && root.drag(NSMakePoint(95, 500)) && scrolledTo(200));
  expect(root.drag(NSMakePoint(95, -500)) && scrolledTo(0));
  expect(root.release() && !root.release());
  root.letGo(7);
  root.regions({});
  expect(!root.wheel(NSMakePoint(5, 5), wheel(-30)));
}
} // namespace

int main(int count, char **values) {
  const std::vector<std::string> arguments(values, values + count);
  @autoreleasepool {
    NSView *const view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
    blockedView(view);
    severalRoots(view);
    teardown(view);
    if (arguments.size() > 1 && !arguments[1].empty()) {
      const auto &gles = arguments.size() > 2 ? arguments[2] : arguments[1];
      pictures(arguments[1], gles);
      scrolledField(arguments[1], gles);
    }
  }
  if (lc::test::failures == 0)
    std::puts("Window contract passed.");
  return lc::test::failures == 0 ? 0 : 1;
}
