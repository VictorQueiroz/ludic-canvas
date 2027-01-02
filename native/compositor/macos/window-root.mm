#include "window-root.hpp"

#include "../glyphs.hpp"
#include "layer-surface.hpp"

#include <algorithm>
#include <cmath>
#include <deque>
#include <iterator>
#include <map>

namespace lc::compositor {
namespace {
/** As src/runtime/scroll-thumb.ts. */
constexpr double track = 14, barWidth = 8, barInset = 2, shortestBar = 20;
constexpr double restSeconds = 0.5, fadeSeconds = 0.25;
/** One line of a mouse wheel, as src/platform/pointer.ts. */
constexpr double line = 32;
/** How late a field's own frame may follow. Only the input method and accessibility can tell. */
constexpr std::int64_t frameDelay = 100 * NSEC_PER_MSEC;

double limit(const RegionArea &region) { return std::max(0.0, region.content - region.viewport.size.height); }

/** The scrollbar of a region, in points. Without one the height is zero. */
NSRect bar(const RegionArea &region, double offset) {
  const double height = region.viewport.size.height, most = limit(region);
  if (most <= 1)
    return NSZeroRect;
  const double length = std::min(height, std::max(shortestBar, height * height / region.content));
  const double start = (height - length) * std::clamp(offset / most, 0.0, 1.0);
  return NSMakeRect(NSMaxX(region.viewport) - ((track + barWidth) / 2), region.viewport.origin.y + start + barInset,
                    barWidth, length - (2 * barInset));
}
} // namespace

/** What the compositor's thread and the view's thread share. Whoever changes where something shows holds the
 * lock until Core Animation has the change, so the two never answer each other's old state. */
struct RootState : std::enable_shared_from_this<RootState> {
  struct Field {
    NSView *host = nil, *view = nil;
    /** The layer of the host, which the compositor's thread may use. */
    CALayer *layer = nil;
    NSSize inset{};
    /** The place that the view's own frame stands for, and how far the picture has moved it since. */
    NSPoint frame{}, moved{};
  };
  struct Bar {
    CALayer *layer = nil;
    NSRect shown{};
    double offset = 0, until = 0;
  };
  struct Picture {
    std::uint64_t sequence = 0;
    /** In pixels, as the offset of each scrolled layer. */
    NSSize size{};
    std::map<std::uint32_t, double> offsets;
  };

  std::mutex mutex;
  CALayer *pixels = [CALayer layer];
  CALayer *bars = [CALayer layer];
  /** Waits for its picture. */
  std::deque<std::pair<std::uint64_t, std::vector<FieldPlace>>> waiting;
  std::map<std::uint32_t, FieldPlace> places;
  std::map<std::uint32_t, Field> fields;
  std::vector<RegionArea> regions;
  std::map<std::uint32_t, Bar> shownBars;
  Picture shown;
  /** Pixels for each point. */
  double scale = 1;
  /** The scrollbar that is held, and where between its ends. */
  std::uint32_t held = 0;
  double grip = 0;
  /** What a wheel has turned since the last whole pixel. */
  std::uint32_t turned = 0;
  double turn = 0;
  bool catching = false, closed = false;

  // Only for the compositor's thread.
  Picture next;

  // All of these with the lock.
  [[nodiscard]] const RegionArea *region(std::uint32_t layer) const {
    const auto found = std::ranges::find(regions, layer, &RegionArea::layer);
    return found == regions.end() ? nullptr : &*found;
  }
  [[nodiscard]] const RegionArea *region(NSPoint at) const {
    const auto found =
        std::ranges::find_if(regions, [&](const RegionArea &each) { return NSPointInRect(at, each.viewport); });
    return found == regions.end() ? nullptr : &*found;
  }
  [[nodiscard]] double offset(std::uint32_t layer) const {
    const auto found = shown.offsets.find(layer);
    return found == shown.offsets.end() ? 0 : found->second / scale;
  }
  [[nodiscard]] std::optional<NSPoint> place(std::uint32_t key) const {
    const auto found = places.find(key);
    if (found == places.end())
      return {};
    return NSMakePoint(found->second.x, found->second.y - offset(found->second.layer));
  }
  void moveFields();
  void moveBars();
  void catchUp();
  void show(IOSurfaceRef picture);
  void look(const Scene &scene);
};

/** Moves what belongs to each field's view, without the view: that is for its own thread, later. */
void RootState::moveFields() {
  bool late = false;
  for (auto &[key, field] : fields) {
    const auto at = place(key).value_or(field.frame);
    const auto moved = NSMakePoint(at.x - field.frame.x, at.y - field.frame.y);
    late = late || moved.x != 0 || moved.y != 0;
    if (NSEqualPoints(moved, field.moved))
      continue;
    field.moved = moved;
    field.layer.sublayerTransform = CATransform3DMakeTranslation(moved.x, moved.y, 0);
  }
  if (!late || catching)
    return;
  catching = true;
  const auto self = shared_from_this();
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, frameDelay), dispatch_get_main_queue(), ^{
    const std::scoped_lock lock(self->mutex);
    self->catching = false;
    if (!self->closed)
      self->catchUp();
  });
}

/** Gives every field the frame it shows at, so a click, the input method and accessibility find it there. */
void RootState::catchUp() {
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  for (auto &[key, field] : fields) {
    if (NSEqualPoints(field.moved, NSZeroPoint))
      continue;
    field.frame = NSMakePoint(field.frame.x + field.moved.x, field.frame.y + field.moved.y);
    field.moved = NSZeroPoint;
    const auto origin = field.host.frame.origin;
    [field.view setFrameOrigin:NSMakePoint(field.frame.x + field.inset.width - origin.x,
                                           field.frame.y + field.inset.height - origin.y)];
    field.layer.sublayerTransform = CATransform3DIdentity;
  }
  [CATransaction commit];
  // Sent before the compositor can show its next picture.
  [CATransaction flush];
}

void RootState::moveBars() {
  std::erase_if(shownBars, [&](const auto &entry) {
    if (region(entry.first) != nullptr)
      return false;
    [entry.second.layer removeFromSuperlayer];
    return true;
  });
  for (const auto &region : regions) {
    const double now = offset(region.layer);
    const NSRect next = bar(region, now);
    auto &entry = shownBars[region.layer];
    if (entry.layer == nil) {
      entry.layer = [CALayer layer];
      CGColorRef gray = CGColorCreateSRGB(0.5, 0.5, 0.5, 0.45);
      entry.layer.backgroundColor = gray;
      CGColorRelease(gray);
      entry.layer.cornerRadius = barWidth / 2;
      entry.layer.opacity = 0;
      [bars addSublayer:entry.layer];
      entry.offset = std::nan("");
    }
    if (!NSEqualRects(next, entry.shown)) {
      entry.shown = next;
      entry.layer.frame = next;
    }
    entry.layer.opacity = held == region.layer ? 1.0F : 0.0F;
    if (held == region.layer) {
      [entry.layer removeAnimationForKey:@"fade"];
      entry.offset = now;
      continue;
    }
    if (entry.offset == now)
      continue;
    entry.offset = now;
    entry.until = CACurrentMediaTime() + restSeconds + fadeSeconds;
    CAKeyframeAnimation *fade = [CAKeyframeAnimation animationWithKeyPath:@"opacity"];
    fade.values = @[ @1, @1, @0 ];
    fade.keyTimes = @[ @0, @(restSeconds / (restSeconds + fadeSeconds)), @1 ];
    fade.duration = restSeconds + fadeSeconds;
    [entry.layer addAnimation:fade forKey:@"fade"];
  }
}

/** On the compositor's thread, before it draws. */
void RootState::look(const Scene &scene) {
  const auto &size = scene.size();
  next.sequence = scene.shown();
  next.size = NSMakeSize(size.pixelWidth, size.pixelHeight);
  next.offsets.clear();
  for (const auto layer : scene.scrolled())
    if (const auto moved = scene.presented(layer, Property::translateY))
      next.offsets[layer] = -*moved;
}

/** On the compositor's thread, with a picture that is finished. */
void RootState::show(IOSurfaceRef picture) {
  const std::scoped_lock lock(mutex);
  shown = next;
  while (!waiting.empty() && waiting.front().first <= shown.sequence) {
    places.clear();
    for (const auto &each : waiting.front().second)
      places[each.key] = each;
    waiting.pop_front();
  }
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  pixels.contents = (__bridge id)picture;
  pixels.contentsScale = scale;
  pixels.bounds = CGRectMake(0, 0, shown.size.width / scale, shown.size.height / scale);
  pixels.position = CGPointMake(shown.size.width / scale / 2, shown.size.height / scale / 2);
  moveFields();
  moveBars();
  [CATransaction commit];
}

namespace {
/** Tells the state what a picture will show, before it is drawn. */
class Follower final : public Painter {
public:
  Follower(std::unique_ptr<Painter> painter, std::shared_ptr<RootState> state)
      : painter_(std::move(painter)), state_(std::move(state)) {}
  Image upload(const AddImage &image) override { return painter_->upload(image); }
  bool draw(const Scene &scene, double now) override {
    state_->look(scene);
    return painter_->draw(scene, now);
  }
  bool capture(const Scene &scene, const Capture &capture) override { return painter_->capture(scene, capture); }
  bool sketch(const Scene &scene, double now) override { return painter_->sketch(scene, now); }

private:
  std::unique_ptr<Painter> painter_;
  std::shared_ptr<RootState> state_;
};

std::unique_ptr<Painter> open(const std::string &egl, const std::string &gles, const std::shared_ptr<RootState> &state) {
  auto surface = LayerSurface::open(egl, gles, [state](IOSurfaceRef picture) { state->show(picture); });
  if (!surface)
    return {};
  gl::Functions functions;
  if (!gl::load(functions, [&](const char *name) { return surface->find(name); }))
    return {};
  auto painter = GlPainter::create(std::move(surface), functions, std::make_unique<GlyphAtlas>(functions));
  return painter ? std::make_unique<Follower>(std::move(painter), state) : nullptr;
}
} // namespace

WindowRoot::WindowRoot(NSView *view, RootOptions options)
    : options_(std::move(options)), state_(std::make_shared<RootState>()) {
  // OpenGL's first row is the bottom one.
  state_->pixels.transform = CATransform3DMakeScale(1, -1, 1);
  // The text fields lie between the two.
  state_->pixels.zPosition = -1;
  state_->bars.zPosition = 1;
  [view.layer addSublayer:state_->pixels];
  [view.layer addSublayer:state_->bars];
  executor_ = std::make_unique<DisplayExecutor>(
      view, [egl = options_.egl, gles = options_.gles, state = state_] { return open(egl, gles, state); },
      DisplayOptions{.notify = options_.notify, .clock = options_.clock});
}

WindowRoot::~WindowRoot() {
  executor_.reset();
  {
    const std::scoped_lock lock(state_->mutex);
    state_->closed = true;
    state_->fields.clear();
  }
  [state_->pixels removeFromSuperlayer];
  [state_->bars removeFromSuperlayer];
}

void WindowRoot::scale(double scale) {
  const std::scoped_lock lock(state_->mutex);
  state_->scale = scale;
}

void WindowRoot::place(std::uint64_t sequence, std::vector<FieldPlace> fields) {
  const std::scoped_lock lock(state_->mutex);
  state_->waiting.emplace_back(sequence, std::move(fields));
  // For a picture that already shows, and so for every list before this one.
  if (sequence <= state_->shown.sequence) {
    state_->places.clear();
    for (const auto &each : state_->waiting.back().second)
      state_->places[each.key] = each;
    state_->waiting.clear();
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    state_->moveFields();
    [CATransaction commit];
  }
}

void WindowRoot::regions(std::vector<RegionArea> regions) {
  const std::scoped_lock lock(state_->mutex);
  state_->regions = std::move(regions);
  if (state_->region(state_->held) == nullptr)
    state_->held = 0;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  state_->moveBars();
  [CATransaction commit];
}

void WindowRoot::hold(std::uint32_t key, const FieldView &view) {
  const std::scoped_lock lock(state_->mutex);
  const auto at = state_->place(key).value_or(view.origin);
  const auto inset = NSMakeSize(view.frame.origin.x - view.origin.x, view.frame.origin.y - view.origin.y);
  state_->fields[key] = {
      .host = view.host, .view = view.field, .layer = view.host.layer, .inset = inset, .frame = at, .moved = {}};
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  view.host.frame = view.viewport;
  view.field.frame = NSMakeRect(at.x + inset.width - view.viewport.origin.x,
                                at.y + inset.height - view.viewport.origin.y, view.frame.size.width,
                                view.frame.size.height);
  view.host.layer.sublayerTransform = CATransform3DIdentity;
  [CATransaction commit];
  [CATransaction flush];
}

void WindowRoot::letGo(std::uint32_t key) {
  const std::scoped_lock lock(state_->mutex);
  state_->fields.erase(key);
}

bool WindowRoot::wheel(NSPoint at, NSEvent *event) {
  // With Control it enlarges, as in a browser.
  if ((event.modifierFlags & NSEventModifierFlagControl) != 0)
    return false;
  const double across = event.scrollingDeltaX, down = event.scrollingDeltaY;
  ScrollBy input;
  {
    const std::scoped_lock lock(state_->mutex);
    const auto *region = state_->region(at);
    if (region == nullptr || state_->shown.sequence == 0)
      return false;
    if (region->sideways &&
        (std::abs(across) > std::abs(down) || (event.modifierFlags & NSEventModifierFlagShift) != 0))
      return false;
    const double unit = event.hasPreciseScrollingDeltas ? 1 : line;
    // Whole pixels, or the text would lie between two rows.
    if (std::exchange(state_->turned, region->layer) != region->layer)
      state_->turn = 0;
    const double distance = state_->turn - (down * unit * state_->scale);
    input = {.layer = region->layer, .distance = std::round(distance)};
    state_->turn = distance - input.distance;
  }
  input.time = options_.clock();
  if (input.distance != 0)
    executor_->post(input);
  return true;
}

bool WindowRoot::press(NSPoint at) {
  const std::scoped_lock lock(state_->mutex);
  const auto *region = state_->region(at);
  if (region == nullptr || at.x < NSMaxX(region->viewport) - track)
    return false;
  const auto found = state_->shownBars.find(region->layer);
  if (found == state_->shownBars.end() || found->second.until < CACurrentMediaTime() ||
      found->second.shown.size.height <= 0)
    return false;
  const auto &shown = found->second.shown;
  const double into = (at.y - shown.origin.y) / shown.size.height;
  state_->held = region->layer;
  state_->grip = into >= 0 && into <= 1 ? into : 0.5;
  return true;
}

bool WindowRoot::drag(NSPoint at) {
  ScrollTo input;
  {
    const std::scoped_lock lock(state_->mutex);
    const auto *region = state_->region(state_->held);
    if (region == nullptr)
      return false;
    const double length = bar(*region, 0).size.height;
    const double travel = region->viewport.size.height - length - (2 * barInset);
    const double start = at.y - region->viewport.origin.y - barInset - (state_->grip * length);
    const double share = travel > 0 ? std::clamp(start / travel, 0.0, 1.0) : 0;
    input = {.layer = region->layer, .offset = std::round(share * limit(*region) * state_->scale)};
  }
  input.time = options_.clock();
  executor_->post(input);
  return true;
}

bool WindowRoot::release() {
  const std::scoped_lock lock(state_->mutex);
  if (std::exchange(state_->held, 0) == 0)
    return false;
  // Shown for a moment more, as after any scrolling.
  for (auto &[layer, entry] : state_->shownBars)
    entry.offset = std::nan("");
  state_->moveBars();
  return true;
}
} // namespace lc::compositor
