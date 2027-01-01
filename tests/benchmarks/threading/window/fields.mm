// Does an AppKit text field stay in step with moving pixels in a real window?
//
//   fields <ANGLE library> <results.json> [runs]
//
// A compositor on its own thread draws a red mark that follows a spring, at up to about 1100 points a second. A
// text field with a green background is supposed to stay beside it. ScreenCaptureKit records the window as the
// window server puts it together, and the distance between the two colors is measured in each recorded picture.
// The program needs a screen and the permission to record it, which it only asks the system about.
#include "../../../../native/compositor/macos/display-executor.hpp"
#include "../../../../native/compositor/macos/layer-surface.hpp"

#import <ScreenCaptureKit/ScreenCaptureKit.h>

#include <cmath>
#include <cstdio>
#include <mach/mach_time.h>
#include <string>

using namespace lc::compositor;
using lc::DrawOp;
using lc::engine::motion::Spec;
using lc::engine::motion::SpringSpec;

namespace {
constexpr CGFloat width = 240, height = 440;
constexpr double middle = 180, swing = 160;
/** How long each recording lasts, and when the main thread is blocked once, in milliseconds. */
constexpr double recorded = 2600, blockAt = 700, blockFor = 1000;

double now() { return CACurrentMediaTime() * 1000; }

enum class Follow : std::uint8_t {
  /** The compositor reports each position, and the main thread moves the field there. */
  reports,
  /** The main thread computes the same motion at each refresh. */
  computes,
  /** Core Animation runs the same motion on the field. */
  animates,
  /** The compositor shows its picture and moves the field in one transaction. */
  transaction,
  /** The same, while the main thread also keeps the field's own frame up to date, ten times a second. */
  rebased,
  /** Core Animation moves one layer that holds both the pixels and the field. */
  parent
};
struct Way {
  Follow follow;
  /** Through ANGLE's own swap chain, a CAMetalLayer. Otherwise an IOSurface in a transaction. */
  bool swapChain;
  const char *name;
};
constexpr std::array ways{
    Way{Follow::reports, true, "reports"},
    Way{Follow::computes, true, "computes"},
    Way{Follow::animates, true, "animates"},
    Way{Follow::computes, false, "computes-surface"},
    Way{Follow::animates, false, "animates-surface"},
    Way{Follow::transaction, false, "transaction"},
    Way{Follow::rebased, false, "transaction-rebased"},
    Way{Follow::parent, false, "parent"},
};
enum class Load : std::uint8_t { free, often, once };
constexpr std::array loads{std::pair{Load::free, "free"}, std::pair{Load::often, "40 of every 100 ms"},
                           std::pair{Load::once, "once for 1000 ms"}};

/** ANGLE's own surface for a layer. */
class SwapChain final : public Surface {
public:
  SwapChain(std::unique_ptr<Egl> egl, CALayer *layer) : egl_(std::move(egl)) {
    constexpr int end = Egl::none;
    surface_ = egl_->entry<void *(void *, void *, void *, const int *)>("CreateWindowSurface")(
        egl_->display(), egl_->config(), (__bridge void *)layer, &end);
    usable_ = surface_ != nullptr && egl_->use(surface_);
  }
  SwapChain(const SwapChain &) = delete;
  SwapChain &operator=(const SwapChain &) = delete;
  ~SwapChain() override {
    std::ignore = egl_->use(nullptr);
    egl_->destroy(surface_);
  }
  void resize(int, int) override {}
  bool present() override {
    return usable_ && egl_->entry<int(void *, void *)>("SwapBuffers")(egl_->display(), surface_) != 0;
  }
  [[nodiscard]] void *find(const char *name) const { return egl_->find(name); }
  [[nodiscard]] bool usable() const { return usable_; }

private:
  std::unique_ptr<Egl> egl_;
  Egl::Name surface_ = nullptr;
  bool usable_ = false;
};

/** Tells the owner where the moving layer is before the picture that shows it there. */
class Watched final : public Painter {
public:
  Watched(std::unique_ptr<Painter> painter, std::function<void(double)> moved)
      : painter_(std::move(painter)), moved_(std::move(moved)) {}
  Image upload(const AddImage &image) override { return painter_->upload(image); }
  bool draw(const Scene &scene, double time) override {
    moved_(scene.presented(1, Property::translateY).value_or(0));
    return painter_->draw(scene, time);
  }

private:
  std::unique_ptr<Painter> painter_;
  std::function<void(double)> moved_;
};

void record(std::vector<float> &frame, DrawOp op, std::initializer_list<float> fields = {}) {
  const auto at = frame.size();
  frame.resize(at + lc::commandStride);
  frame[at] = static_cast<float>(op);
  std::ranges::copy(fields, frame.begin() + static_cast<std::ptrdiff_t>(at) + 1);
}

/** One moving layer over a quiet background, with enough shapes to be a real interface. */
Commit scene(double scale, double start, bool moving) {
  Commit commit;
  commit.sequence = 1;
  commit.time = start;
  commit.size = {static_cast<float>(width), static_cast<float>(height), static_cast<int>(width * scale),
                 static_cast<int>(height * scale)};
  auto &frame = commit.commands;
  record(frame, DrawOp::rect, {0, 0, width, height, 0.05F, 0.05F, 0.05F, 1});
  for (int row = 0; row < 300; row++)
    record(frame, DrawOp::rect, {static_cast<float>(4 + (row % 10 * 23)), static_cast<float>(4 + (row / 10 * 14)), 20, 10,
                                 0.1F, 0.1F, 0.1F, 1, 3});
  record(frame, DrawOp::layerOpen, {1, 0, 0, width, 60, 0, 0, 1, 0, static_cast<float>(middle), 1, 1, 0, 0, 0});
  record(frame, DrawOp::rect, {10, 20, 30, 24, 1, 0, 0, 1});
  record(frame, DrawOp::layerClose);
  if (moving)
    commit.animations.push_back({.layer = 1,
                                 .property = Property::translateY,
                                 .target = middle,
                                 .spec = Spec{SpringSpec{.response = 900, .dampingFraction = 0.02}},
                                 .from = middle - swing});
  return commit;
}

/** The same motion, for whoever else needs it. */
class Copy {
public:
  explicit Copy(const Commit &commit) { scene_.apply(commit, {}, results_); }
  double at(double time) {
    scene_.advance(time, results_);
    return scene_.presented(1, Property::translateY).value_or(0);
  }

private:
  Scene scene_;
  std::vector<Result> results_;
};

CAKeyframeAnimation *animation(const Commit &commit, double base) {
  Copy copy(commit);
  NSMutableArray *values = [NSMutableArray array];
  constexpr double seconds = 6;
  constexpr int steps = static_cast<int>(seconds * 240);
  for (int step = 0; step <= steps; step++)
    [values addObject:[NSValue valueWithCATransform3D:CATransform3DMakeTranslation(
                                                          0, copy.at(commit.time + (step * 1000.0 / 240)) - base, 0)]];
  CAKeyframeAnimation *result = [CAKeyframeAnimation animationWithKeyPath:@"sublayerTransform"];
  result.values = values;
  result.duration = seconds;
  result.beginTime = commit.time / 1000;
  return result;
}

/** How far the moving layer is from the field's own frame, in the picture that shows. Whoever holds the lock may
 * change both, in one transaction. */
struct Offset {
  std::mutex mutex;
  double layer = 0, frame = 0;
  /** In the picture that is being drawn. Only for the compositor's thread. */
  double next = 0;
};

struct Seen {
  double time, pixels, field;
};

/** The recorder's clock counts ticks. */
double milliseconds(std::uint64_t ticks) {
  mach_timebase_info_data_t base{};
  mach_timebase_info(&base);
  return static_cast<double>(ticks) * base.numer / base.denom / 1e6;
}
} // namespace

@interface Recorder : NSObject <SCStreamOutput> {
@public
  std::mutex mutex;
  std::vector<Seen> seen;
  double scale;
}
@end
@implementation Recorder
/** The middle of a mark in one column, in points: weighted by how much of its color each pixel has. */
static double center(const std::uint8_t *pixels, std::size_t row, std::size_t rows, std::size_t x, int channel) {
  double sum = 0, weight = 0;
  for (std::size_t y = 0; y < rows; y++) {
    const std::uint8_t *at = pixels + (y * row) + (x * 4);
    const int other = std::max(at[channel == 2 ? 1 : 2], at[0]);
    const double color = std::max(0, at[channel] - other - 40);
    sum += color * (static_cast<double>(y) + 0.5);
    weight += color;
  }
  return weight > 0 ? sum / weight : std::nan("");
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
  CVImageBufferRef image = CMSampleBufferGetImageBuffer(sample);
  if (image == nullptr)
    return;
  NSArray *attached = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
  const auto shown = [attached.firstObject[SCStreamFrameInfoDisplayTime] unsignedLongLongValue];
  CVPixelBufferLockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
  const auto *pixels = static_cast<const std::uint8_t *>(CVPixelBufferGetBaseAddress(image));
  const auto row = CVPixelBufferGetBytesPerRow(image), rows = CVPixelBufferGetHeight(image);
  const Seen found{milliseconds(shown),
                   center(pixels, row, rows, static_cast<std::size_t>(25 * scale), 2) / scale,
                   center(pixels, row, rows, static_cast<std::size_t>(210 * scale), 1) / scale};
  CVPixelBufferUnlockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
  const std::scoped_lock lock(mutex);
  seen.push_back(found);
}
@end

/** Calls a block at each refresh, on the main thread. */
@interface Ticker : NSObject
@property(nonatomic, copy) void (^tick)(CADisplayLink *);
@end
@implementation Ticker
- (void)refresh:(CADisplayLink *)link {
  self.tick(link);
}
@end

@interface Flipped : NSView
@end
@implementation Flipped
- (BOOL)isFlipped {
  return YES;
}
@end

namespace {
/** One window with one way to keep its field in place. Everything happens on the main thread, except what the
 * compositor does. */
class Trial {
public:
  Trial(const Way &way, const std::string &library, bool moving) : way_(way) {
    const NSRect screen = NSScreen.mainScreen.visibleFrame;
    // A panel that never becomes active leaves the keyboard to whoever is using the computer.
    window_ = [[NSPanel alloc] initWithContentRect:NSMakeRect(NSMaxX(screen) - width - 20, NSMinY(screen) + 20, width, height)
                                         styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                           backing:NSBackingStoreBuffered
                                             defer:NO];
    window_.level = NSFloatingWindowLevel;
    window_.releasedWhenClosed = NO;
    window_.ignoresMouseEvents = YES;
    Flipped *root = [[Flipped alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    root.wantsLayer = YES;
    window_.contentView = root;
    // Holds the pixels and the field's view. Only the last way moves it.
    Flipped *both = [[Flipped alloc] initWithFrame:root.bounds];
    both.wantsLayer = YES;
    [root addSubview:both];
    NSView *canvas = [[NSView alloc] initWithFrame:root.bounds];
    canvas.layer = [CALayer layer];
    canvas.wantsLayer = YES;
    CALayer *pixels = [CALayer layer];
    pixels.frame = canvas.bounds;
    // OpenGL's first row is the bottom one. ANGLE turns the pictures of its own swap chain itself.
    if (!way.swapChain)
      pixels.transform = CATransform3DMakeScale(1, -1, 1);
    [canvas.layer addSublayer:pixels];
    [both addSubview:canvas];
    Flipped *host = [[Flipped alloc] initWithFrame:root.bounds];
    host.wantsLayer = YES;
    [both addSubview:host];
    field_ = [[NSTextField alloc] initWithFrame:NSMakeRect(60, 20 + middle, 170, 24)];
    field_.stringValue = @"A real field";
    field_.bordered = NO;
    field_.drawsBackground = YES;
    field_.backgroundColor = [NSColor colorWithSRGBRed:0 green:1 blue:0 alpha:1];
    field_.textColor = NSColor.blackColor;
    [host addSubview:field_];
    [window_ orderFrontRegardless];
    [root layoutSubtreeIfNeeded];
    [CATransaction flush];

    scale_ = window_.backingScaleFactor;
    pixels.contentsScale = scale_;
    const bool still = way.follow == Follow::parent || !moving;
    const double start = now() + 100;
    const auto commit = scene(scale_, start, !still);
    const auto motion = scene(scale_, start, moving);
    const auto open = [library, way, pixels, hostLayer = host.layer, field = field_, alive = alive_,
                       offset = offset_]() -> std::unique_ptr<Painter> {
      std::unique_ptr<Surface> surface;
      gl::Functions functions;
      bool complete = false;
      if (way.swapChain) {
        auto chain = std::make_unique<SwapChain>(Egl::open(library, library), pixels);
        if (!chain->usable())
          return {};
        complete = gl::load(functions, [&](const char *name) { return chain->find(name); });
        surface = std::move(chain);
      } else {
        const bool together = way.follow == Follow::transaction || way.follow == Follow::rebased;
        auto own = LayerSurface::open(library, library, [=](IOSurfaceRef picture) {
          const std::scoped_lock lock(offset->mutex);
          offset->layer = offset->next;
          [CATransaction begin];
          [CATransaction setDisableActions:YES];
          pixels.contents = (__bridge id)picture;
          if (together)
            hostLayer.sublayerTransform = CATransform3DMakeTranslation(0, offset->layer - offset->frame, 0);
          [CATransaction commit];
        });
        if (!own)
          return {};
        complete = gl::load(functions, [&](const char *name) { return own->find(name); });
        surface = std::move(own);
      }
      if (!complete)
        return {};
      auto painter = GlPainter::create(std::move(surface), functions);
      if (!painter)
        return {};
      return std::make_unique<Watched>(std::move(painter), [=](double y) {
        offset->next = y - middle;
        if (way.follow == Follow::reports)
          dispatch_async(dispatch_get_main_queue(), ^{
            if (*alive)
              [field setFrameOrigin:NSMakePoint(60, 20 + y)];
          });
      });
    };
    executor_ = std::make_unique<DisplayExecutor>(canvas, open, DisplayOptions{.clock = now});
    executor_->post(commit);
    if (!moving)
      return;
    if (way.follow == Follow::computes) {
      ticker_ = [[Ticker alloc] init];
      auto copy = std::make_shared<Copy>(motion);
      NSTextField *field = field_;
      ticker_.tick = ^(CADisplayLink *link) {
        [field setFrameOrigin:NSMakePoint(60, 20 + copy->at(link.targetTimestamp * 1000))];
      };
      link_ = [root displayLinkWithTarget:ticker_ selector:@selector(refresh:)];
      [link_ addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    } else if (way.follow == Follow::rebased) {
      NSTextField *field = field_;
      CALayer *hostLayer = host.layer;
      const auto offset = offset_;
      timer_ = [NSTimer scheduledTimerWithTimeInterval:0.1
                                               repeats:YES
                                                 block:^(NSTimer *) {
                                                   const std::scoped_lock lock(offset->mutex);
                                                   offset->frame = offset->layer;
                                                   [CATransaction setDisableActions:YES];
                                                   [field setFrameOrigin:NSMakePoint(60, 20 + middle + offset->frame)];
                                                   hostLayer.sublayerTransform = CATransform3DIdentity;
                                                   // Sent before the compositor can show its next picture.
                                                   [CATransaction flush];
                                                 }];
    } else if (way.follow == Follow::animates) {
      [host.layer addAnimation:animation(motion, middle) forKey:@"motion"];
    } else if (way.follow == Follow::parent) {
      [both.layer addAnimation:animation(motion, middle) forKey:@"motion"];
    }
  }
  Trial(const Trial &) = delete;
  Trial &operator=(const Trial &) = delete;
  ~Trial() {
    *alive_ = false;
    [link_ invalidate];
    [timer_ invalidate];
    executor_.reset();
    [window_ close];
  }
  [[nodiscard]] CGWindowID window() const { return static_cast<CGWindowID>(window_.windowNumber); }
  [[nodiscard]] double scale() const { return scale_; }
  [[nodiscard]] bool failed() {
    return std::ranges::any_of(executor_->drain(), [](const Result &result) {
      return std::holds_alternative<Failed>(result) || std::holds_alternative<Refused>(result);
    });
  }

private:
  Way way_;
  NSPanel *window_;
  NSTextField *field_;
  Ticker *ticker_;
  CADisplayLink *link_;
  NSTimer *timer_;
  std::shared_ptr<Offset> offset_ = std::make_shared<Offset>();
  double scale_ = 1;
  std::shared_ptr<bool> alive_ = std::make_shared<bool>(true);
  std::unique_ptr<DisplayExecutor> executor_;
};

void onMain(void (^work)()) { dispatch_sync(dispatch_get_main_queue(), work); }

/** Records a window for a while. Empty if the system does not allow it. */
std::vector<Seen> watch(CGWindowID window, double scale, double milliseconds) {
  __block SCWindow *found = nil;
  const auto ready = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                            onScreenWindowsOnly:YES
                                              completionHandler:^(SCShareableContent *content, NSError *error) {
                                                if (error)
                                                  std::fprintf(stderr, "%s\n", error.localizedDescription.UTF8String);
                                                for (SCWindow *each in content.windows)
                                                  if (each.windowID == window)
                                                    found = each;
                                                dispatch_semaphore_signal(ready);
                                              }];
  dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
  if (!found)
    return {};
  SCStreamConfiguration *configuration = [[SCStreamConfiguration alloc] init];
  configuration.width = static_cast<std::size_t>(width * scale);
  configuration.height = static_cast<std::size_t>(height * scale);
  configuration.minimumFrameInterval = CMTimeMake(1, 120);
  configuration.pixelFormat = kCVPixelFormatType_32BGRA;
  configuration.colorSpaceName = kCGColorSpaceSRGB;
  configuration.showsCursor = NO;
  configuration.ignoreShadowsSingleWindow = YES;
  configuration.queueDepth = 8;
  Recorder *recorder = [[Recorder alloc] init];
  recorder->scale = scale;
  SCStream *stream = [[SCStream alloc] initWithFilter:[[SCContentFilter alloc] initWithDesktopIndependentWindow:found]
                                        configuration:configuration
                                             delegate:nil];
  NSError *error = nil;
  [stream addStreamOutput:recorder
                     type:SCStreamOutputTypeScreen
       sampleHandlerQueue:dispatch_queue_create("recorder", DISPATCH_QUEUE_SERIAL)
                    error:&error];
  const auto done = ^(NSError *problem) {
    if (problem)
      std::fprintf(stderr, "%s\n", problem.localizedDescription.UTF8String);
    dispatch_semaphore_signal(ready);
  };
  [stream startCaptureWithCompletionHandler:done];
  dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
  std::this_thread::sleep_for(std::chrono::duration<double, std::milli>(milliseconds));
  [stream stopCaptureWithCompletionHandler:done];
  dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
  const std::scoped_lock lock(recorder->mutex);
  return recorder->seen;
}

double percentile(std::vector<double> values, double share) {
  if (values.empty())
    return std::nan("");
  std::ranges::sort(values);
  return values[std::min(values.size() - 1, static_cast<std::size_t>(std::ceil(share * static_cast<double>(values.size()))) - 1)];
}
double largest(const std::vector<double> &values) { return values.empty() ? std::nan("") : std::ranges::max(values); }

void block(Load load, std::stop_token stop) {
  const auto busy = [](double milliseconds) {
    dispatch_async(dispatch_get_main_queue(), ^{
      const double end = now() + milliseconds;
      while (now() < end) {
      }
    });
  };
  if (load == Load::once) {
    std::this_thread::sleep_for(std::chrono::duration<double, std::milli>(blockAt));
    busy(blockFor);
  }
  while (load == Load::often && !stop.stop_requested()) {
    busy(40);
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
  }
}

/** One recording. Returns a line of JSON, or nothing if it has no result. */
std::string trial(const Way &way, Load load, const char *loadName, const std::string &library, int run) {
  const auto record = [&](bool moving, double milliseconds) {
    __block std::unique_ptr<Trial> shown;
    __block bool failed = false;
    onMain(^{
      shown = std::make_unique<Trial>(way, library, moving);
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    std::vector<Seen> seen;
    {
      const std::jthread blocker([&](const std::stop_token &stop) { block(moving ? load : Load::free, stop); });
      seen = watch(shown->window(), shown->scale(), milliseconds);
    }
    onMain(^{
      failed = shown->failed();
      shown.reset();
    });
    if (failed)
      seen.clear();
    std::erase_if(seen, [](const Seen &each) { return std::isnan(each.pixels) || std::isnan(each.field); });
    return seen;
  };
  // At rest, the two marks are a fixed distance apart.
  const auto still = record(false, 300);
  const auto seen = record(true, recorded);
  if (still.empty() || seen.size() < 2) {
    std::fprintf(stderr, "%s, %s: no recording\n", way.name, loadName);
    return {};
  }
  const double rest = still.back().field - still.back().pixels;
  std::vector<double> distances, pixelGaps, fieldGaps, steps;
  double pixelsAt = seen.front().time, fieldAt = pixelsAt;
  for (std::size_t i = 0; i < seen.size(); i++) {
    distances.push_back(std::abs(seen[i].field - seen[i].pixels - rest));
    if (i == 0)
      continue;
    steps.push_back(std::abs(seen[i].pixels - seen[i - 1].pixels));
    if (std::abs(seen[i].pixels - seen[i - 1].pixels) > 0.1) {
      pixelGaps.push_back(seen[i].time - pixelsAt);
      pixelsAt = seen[i].time;
    }
    if (std::abs(seen[i].field - seen[i - 1].field) > 0.1) {
      fieldGaps.push_back(seen[i].time - fieldAt);
      fieldAt = seen[i].time;
    }
  }
  std::array<char, 512> line{};
  std::snprintf(line.data(), line.size(),
                R"({"way":"%s","main":"%s","run":%d,"pictures":%zu,"rest":%.3f,"distance":{"p50":%.2f,"p95":%.2f,"longest":%.2f},)"
                R"("pixelGap":{"p95":%.1f,"longest":%.1f},"fieldGap":{"p95":%.1f,"longest":%.1f},"largestStep":%.1f})",
                way.name, loadName, run, seen.size(), rest, percentile(distances, 0.5), percentile(distances, 0.95),
                largest(distances), percentile(pixelGaps, 0.95), largest(pixelGaps), percentile(fieldGaps, 0.95),
                largest(fieldGaps), largest(steps));
  return line.data();
}
} // namespace

int main(int argc, const char **argv) {
  if (argc < 3) {
    std::fputs("Usage: fields <ANGLE library> <results.json> [runs] [way]\n", stderr);
    return 2;
  }
  if (!CGPreflightScreenCaptureAccess()) {
    std::fputs("This program may not record the screen, so it cannot measure anything.\n", stderr);
    return 1;
  }
  const std::string library = argv[1], output = argv[2], only = argc > 4 ? argv[4] : "";
  const int runs = argc > 3 ? std::atoi(argv[3]) : 3;
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    int status = 0;
    std::thread driver([&] {
      std::string lines;
      for (int run = 1; run <= runs; run++)
        for (const auto &way : ways)
          for (const auto &[load, name] : loads) {
            if (!only.empty() && only != way.name)
              continue;
            @autoreleasepool {
              const auto line = trial(way, load, name, library, run);
              if (line.empty()) {
                status = 1;
                continue;
              }
              std::printf("%s\n", line.c_str());
              std::fflush(stdout);
              lines += (lines.empty() ? "  " : ",\n  ") + line;
            }
          }
      if (FILE *file = std::fopen(output.c_str(), "w"); file != nullptr) {
        std::fprintf(file, "[\n%s\n]\n", lines.c_str());
        std::fclose(file);
      }
      dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp stop:nil];
        [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
                                          timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0]
                 atStart:NO];
      });
    });
    [NSApp run];
    driver.join();
    return status;
  }
}
