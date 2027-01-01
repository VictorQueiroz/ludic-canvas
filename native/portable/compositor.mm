// A macOS host that draws with the compositor of native/compositor. macos.mm is the host that draws with Skia.
//
// Three threads share the work. The main one has the windows, input, text fields and accessibility. The
// application has one of its own, and so has the compositor of each window. The main thread never waits for the
// application. The application waits for the main thread only to open a window, so the two cannot block
// each other.
#include "app.hpp"
#include "compositor/macos/window-root.hpp"
#include "compositor/wire.hpp"
#include "compositor-text.hpp"
#include "script-thread.hpp"
#include "text-bindings.hpp"
#include <cstring>
#include <future>
#include <iostream>

using namespace lc;

namespace {
/** The size of a view, for any thread. */
struct Extent {
  std::mutex mutex;
  NSSize size = NSZeroSize;
  double scale = 1;
};
/** What the user has typed: how often each editor has changed. */
using Edits = std::map<uint32_t, uint64_t>;
} // namespace

// Only the main thread uses it, except for `root` and `extent`.
@interface LCCompositorView : LCView {
@public
  std::unique_ptr<compositor::WindowRoot> root;
  std::shared_ptr<Extent> extent;
  /** Sends an event to the application. `declined` runs here, if the application leaves the event alone. */
  std::function<void(NSDictionary *event, uint64_t edit, dispatch_block_t declined)> send;
  Edits typed, seen;
}
@property(nonatomic) BOOL listens;
/** Cuts off the field it contains, and moves with the pictures. */
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, NSView *> *hosts;
- (void)sync:(NSArray *)nodes seen:(const Edits &)edits;
@end

@interface LCFieldHost : NSView
@end
@implementation LCFieldHost
- (BOOL)isFlipped {
  return YES;
}
- (NSView *)hitTest:(NSPoint)point {
  NSView *hit = [super hitTest:point];
  return hit == self ? nil : hit;
}
@end

@implementation LCCompositorView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (self) {
    extent = std::make_shared<Extent>();
    extent->size = frame.size;
    self.hosts = [NSMutableDictionary dictionary];
    CGColorRef color = CGColorCreateSRGB(16 / 255.0, 22 / 255.0, 32 / 255.0, 1);
    self.layer.backgroundColor = color;
    CGColorRelease(color);
    self.layer.masksToBounds = YES;
  }
  return self;
}
- (void)viewDidChangeBackingProperties {
  [super viewDidChangeBackingProperties];
  if (!root || !self.window)
    return;
  const double scale = self.window.backingScaleFactor;
  root->scale(scale);
  const std::scoped_lock lock(extent->mutex);
  extent->scale = scale;
}
- (void)setFrameSize:(NSSize)size {
  [super setFrameSize:size];
  // NSView's own initializer can call this.
  if (!extent)
    return;
  const std::scoped_lock lock(extent->mutex);
  extent->size = size;
}
- (BOOL)emit:(NSDictionary *)event {
  return [self emit:event otherwise:nil];
}
- (BOOL)emit:(NSDictionary *)event otherwise:(dispatch_block_t)fallback {
  if (!self.listens || !send)
    return NO;
  const bool edit = [event[@"type"] isEqual:@"edit"];
  send(event, edit ? ++typed[[event[@"key"] unsignedIntValue]] : 0, fallback);
  return YES;
}
- (BOOL)isAhead:(NSNumber *)key {
  const auto last = typed.find(key.unsignedIntValue), known = seen.find(key.unsignedIntValue);
  return last != typed.end() && (known == seen.end() || known->second < last->second);
}
- (void)sync:(NSArray *)nodes seen:(const Edits &)edits {
  seen = edits;
  [self sync:nodes];
}
- (void)mountEditor:(NSView *)editor key:(NSNumber *)key {
  LCFieldHost *host = [[LCFieldHost alloc] initWithFrame:self.bounds];
  host.wantsLayer = YES;
  host.layer.masksToBounds = YES;
  [host addSubview:editor];
  [self addSubview:host];
  self.hosts[key] = host;
}
- (void)unmountEditor:(NSView *)editor key:(NSNumber *)key {
  if (root)
    root->letGo(key.unsignedIntValue);
  [editor removeFromSuperview];
  [self.hosts[key] removeFromSuperview];
  [self.hosts removeObjectForKey:key];
}
- (void)placeEditor:(NSView *)editor node:(NSDictionary *)node frame:(NSRect)frame {
  NSDictionary *clip = node[@"clip"];
  const NSRect viewport = clip ? NSMakeRect([clip[@"x"] doubleValue], [clip[@"y"] doubleValue],
                                            [clip[@"w"] doubleValue], [clip[@"h"] doubleValue])
                               : self.bounds;
  root->hold([node[@"key"] unsignedIntValue],
             {.host = self.hosts[node[@"key"]],
              .field = editor,
              .viewport = viewport,
              .frame = frame,
              .origin = NSMakePoint([node[@"x"] doubleValue], [node[@"y"] doubleValue])});
}
- (void)scrollWheel:(NSEvent *)event {
  if (!root || !root->wheel([self convertPoint:event.locationInWindow fromView:nil], event))
    [super scrollWheel:event];
}
- (void)mouseDown:(NSEvent *)event {
  if (!root || !root->press([self convertPoint:event.locationInWindow fromView:nil]))
    [super mouseDown:event];
}
- (void)mouseDragged:(NSEvent *)event {
  if (!root || !root->drag([self convertPoint:event.locationInWindow fromView:nil]))
    [super mouseDragged:event];
}
- (void)mouseUp:(NSEvent *)event {
  if (!root || !root->release())
    [super mouseUp:event];
}
- (void)dispose {
  send = nullptr;
  [super dispose];
  root.reset();
}
@end

@interface LCScriptDelegate : LCDelegate
/** Asks the application to end. The program ends once it has. */
@property(nonatomic, copy) dispatch_block_t quit;
@end
@implementation LCScriptDelegate
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  if (!self.terminating) {
    self.terminating = YES;
    self.quit();
  }
  return NSTerminateCancel;
}
@end

namespace {
/** The first field of a commit in native/compositor/wire.cpp. */
constexpr double commitKind = 1;

uint32_t checkedUnsigned(double value) {
  if (!std::isfinite(value) || value < 0 || value > UINT32_MAX || std::floor(value) != value)
    throw std::runtime_error("Invalid layer or field");
  return static_cast<uint32_t>(value);
}

/** What a typed array of this type holds. */
template <class Number> std::vector<Number> numbers(jsi::Runtime &rt, const jsi::Value &value) {
  const auto array = value.asObject(rt);
  const auto buffer = array.getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
  const auto size = [&](const char *name) {
    return static_cast<size_t>(array.getProperty(rt, name).asNumber());
  };
  const size_t offset = size("byteOffset"), bytes = size("byteLength");
  if (size("BYTES_PER_ELEMENT") != sizeof(Number) || offset > buffer.size(rt) ||
      bytes > buffer.size(rt) - offset || bytes > size_t{256} * 1024 * 1024)
    throw std::runtime_error("Invalid array for the compositor");
  std::vector<Number> result(bytes / sizeof(Number));
  if (bytes != 0)
    std::memcpy(result.data(), buffer.data(rt) + offset, bytes);
  return result;
}

template <size_t width> std::vector<std::array<double, width>> rows(const std::vector<double> &values) {
  if (values.size() % width != 0 || !std::ranges::all_of(values, [](double value) { return std::isfinite(value); }))
    throw std::runtime_error("Invalid table for the compositor");
  std::vector<std::array<double, width>> result(values.size() / width);
  for (size_t i = 0; i < values.size(); i++)
    result[i / width][i % width] = values[i];
  return result;
}

/** Only for what the application cannot go on without, because it waits. */
void onMain(const std::function<void()> &work) {
  __block std::exception_ptr error;
  dispatch_sync(dispatch_get_main_queue(), ^{
    try {
      work();
    } catch (...) {
      error = std::current_exception();
    }
  });
  if (error)
    std::rethrow_exception(error);
}

/** A surface as the application's thread knows it. */
/** The runs of a surface. Its compositor hears of each, before any picture that shows it. */
class SurfaceText {
public:
  compositor::WindowRoot *root = nullptr;
  uint32_t add(const std::shared_ptr<const GlyphRun> &run) {
    const auto id = runs_.add(run);
    root->send(compositor::AddText{.id = id, .run = run->glyphs});
    return id;
  }
  [[nodiscard]] RunPtr get(uint32_t id) const { return runs_.get(id); }
  void release(uint32_t id) {
    runs_.release(id);
    root->send(compositor::ReleaseText{id});
  }

private:
  TextStore runs_;
};

struct Surface {
  LCCompositorView *view = nil;
  /** The view's own. The view goes away only after this has. */
  compositor::WindowRoot *root = nullptr;
  std::shared_ptr<Extent> extent;
  std::shared_ptr<jsi::Function> listener;
  NSArray *semantics = @[];
  /** The edits that the application has been told of. */
  Edits edits;
  uint32_t images = 0;
  SurfaceText text;
};

/** Everything of the application's thread. */
class Application {
public:
  Application(LCDelegate *delegate, std::filesystem::path bundle, bool test)
      : delegate_(delegate), bundle_(std::move(bundle)), test_(test) {
    // Two files of one copy of ANGLE, or one that holds both.
    const auto libraries = std::filesystem::path(NSBundle.mainBundle.privateFrameworksPath.UTF8String);
    const auto separate = libraries / "libGLESv2.dylib";
    egl_ = (libraries / "libEGL.dylib").string();
    gles_ = std::filesystem::exists(separate) ? separate.string() : egl_;
  }
  /** Set it before the thread starts. */
  ScriptThread *thread = nullptr;

  void open(Engine &engine);
  void close(Engine &engine);
  /** What a surface's user has done. */
  void event(Engine &engine, uint32_t id, NSDictionary *event, uint64_t edit, dispatch_block_t declined);
  /** Lets every root end as if its window was closed. */
  void quit(Engine &engine);

private:
  Surface &surface(const jsi::Value &id) {
    const auto found = surfaces_.find(static_cast<uint32_t>(id.asNumber()));
    if (found == surfaces_.end())
      throw std::runtime_error("Surface destroyed or unknown");
    return found->second;
  }
  bool deliver(Engine &engine, uint32_t id, NSDictionary *event);
  bool focus(Engine &engine, const jsi::Value &id, double key, bool select);
  void bindWindow(Engine &engine);
  void bindCompositor(Engine &engine);
  void bindTest(Engine &engine);
  template <class Function> void bind(Engine &engine, const char *name, unsigned count, const Function &function) {
    engine.bind(name, count, [function](auto &rt, const auto &, const auto *args, size_t given) -> jsi::Value {
      // This thread has no run loop that would empty a pool.
      @autoreleasepool {
        return function(rt, args, given);
      }
    });
  }

  LCDelegate *delegate_;
  // Only for the application's thread.
  compositor::CoreTextFonts fonts_;
  std::filesystem::path bundle_;
  std::string egl_, gles_;
  bool test_ = false, started_ = false;
  std::map<uint32_t, Surface> surfaces_;
  uint32_t last_ = 0;
};

bool Application::deliver(Engine &engine, uint32_t id, NSDictionary *event) {
  const auto found = surfaces_.find(id);
  if (found == surfaces_.end() || !found->second.listener)
    return false;
  // The callback may destroy the surface.
  const auto listener = found->second.listener;
  auto &rt = engine.runtime();
  try {
    const auto result = listener->call(rt, inputEvent(rt, event));
    rt.drainMicrotasks();
    return result.isBool() && result.getBool();
  } catch (const std::exception &error) {
    engine.errors.emplace_back(error.what());
    std::cerr << error.what() << '\n';
    return false;
  }
}

void Application::event(Engine &engine, uint32_t id, NSDictionary *event, uint64_t edit, dispatch_block_t declined) {
  @autoreleasepool {
    const auto found = surfaces_.find(id);
    if (found == surfaces_.end())
      return;
    if (edit != 0)
      found->second.edits[[event[@"key"] unsignedIntValue]] = edit;
    if (!deliver(engine, id, event) && declined)
      dispatch_async(dispatch_get_main_queue(), declined);
  }
}

void Application::quit(Engine &engine) {
  @autoreleasepool {
    std::vector<uint32_t> ids;
    ids.reserve(surfaces_.size());
    for (const auto &[id, surface] : surfaces_)
      ids.push_back(id);
    for (const auto id : ids)
      deliver(engine, id, @{@"type" : @"close"});
  }
}

/** The application learns of its focus at once, as it does from the other host. The window follows. */
bool Application::focus(Engine &engine, const jsi::Value &id, double key, bool select) {
  const auto &target = surface(id);
  const auto number = static_cast<NSInteger>(key);
  bool editor = false;
  for (NSDictionary *node in target.semantics)
    if ([node[@"key"] integerValue] == number && node[@"editor"]) {
      if ([node[@"hidden"] boolValue])
        return false;
      editor = true;
    }
  LCCompositorView *view = target.view;
  dispatch_async(dispatch_get_main_queue(), ^{
    if (![view moveFocus:number])
      return;
    [view announceFocus:number];
    if (select)
      [view selectText:number];
  });
  deliver(engine, static_cast<uint32_t>(id.asNumber()),
          @{@"type" : @"focus", @"key" : number != 0 ? @(number) : NSNull.null});
  return !select || editor;
}

void Application::bindWindow(Engine &engine) {
  bind(engine, "createSurface", 3, [this, &engine](auto &rt, const auto *args, size_t) {
    const double w = args[1].asNumber(), h = args[2].asNumber();
    if (!std::isfinite(w) || !std::isfinite(h) || w <= 0 || h <= 0 || w > 8192 || h > 8192)
      throw std::runtime_error("Invalid window dimensions");
    NSString *title = ns(args[0].asString(rt).utf8(rt));
    const auto id = ++last_;
    auto &made = surfaces_[id];
    onMain([&] {
      LCCompositorView *view = [[LCCompositorView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
      view->root = std::make_unique<compositor::WindowRoot>(
          view, compositor::RootOptions{.egl = egl_, .gles = gles_, .clock = engine.clock()});
      view->send = [this, id](NSDictionary *event, uint64_t edit, dispatch_block_t declined) {
        if (thread != nullptr)
          thread->post([this, id, event, edit, declined](Engine &engine) {
            this->event(engine, id, event, edit, declined);
          });
      };
      NSWindow *window = makeWindow(title, view, delegate_);
      view->root->scale(window.backingScaleFactor);
      view->extent->scale = window.backingScaleFactor;
      made.view = view;
      made.root = view->root.get();
      made.text.root = made.root;
      made.extent = view->extent;
      [window center];
      [window makeKeyAndOrderFront:nil];
      // Without a window there is nothing to activate.
      [NSApp activateIgnoringOtherApps:YES];
    });
    return jsi::Value(double(id));
  });
  bind(engine, "destroySurface", 1, [this](auto &, const auto *args, size_t) {
    LCCompositorView *view = surface(args[0]).view;
    surfaces_.erase(static_cast<uint32_t>(args[0].asNumber()));
    dispatch_async(dispatch_get_main_queue(), ^{
      NSWindow *window = view.window;
      [view dispose];
      window.contentView = nil;
      [window close];
    });
    return jsi::Value::undefined();
  });
  bind(engine, "size", 1, [this](auto &rt, const auto *args, size_t) {
    auto &extent = *surface(args[0]).extent;
    const std::scoped_lock lock(extent.mutex);
    jsi::Object size(rt);
    size.setProperty(rt, "width", extent.size.width);
    size.setProperty(rt, "height", extent.size.height);
    size.setProperty(rt, "scale", extent.scale);
    return jsi::Value(std::move(size));
  });
  bind(engine, "listen", 2, [this](auto &rt, const auto *args, size_t) {
    auto &target = surface(args[0]);
    target.listener =
        args[1].isNull() ? nullptr : std::make_shared<jsi::Function>(args[1].asObject(rt).asFunction(rt));
    LCCompositorView *view = target.view;
    const BOOL listens = target.listener != nullptr;
    dispatch_async(dispatch_get_main_queue(), ^{
      view.listens = listens;
    });
    return jsi::Value::undefined();
  });
  bind(engine, "semantics", 2, [this](auto &rt, const auto *args, size_t) {
    auto &target = surface(args[0]);
    auto buffer = args[1].asObject(rt).getArrayBuffer(rt);
    NSArray *nodes = applySemanticDelta(target.semantics, {buffer.data(rt), buffer.size(rt)});
    target.semantics = nodes;
    LCCompositorView *view = target.view;
    const auto edits = target.edits;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (view->root)
        [view sync:nodes seen:edits];
    });
    return jsi::Value::undefined();
  });
  bind(engine, "focus", 2, [this, &engine](auto &, const auto *args, size_t) {
    return jsi::Value(focus(engine, args[0], args[1].asNumber(), false));
  });
  bind(engine, "selectEditor", 2, [this, &engine](auto &, const auto *args, size_t) {
    return jsi::Value(focus(engine, args[0], args[1].asNumber(), true));
  });
  bind(engine, "textCaret", 1, [this](auto &, const auto *args, size_t count) {
    LCCompositorView *view = surface(args[0]).view;
    if (count != 1 && count != 5)
      throw std::runtime_error("Expected a surface and optional text caret rectangle");
    NSValue *caret = nil;
    if (count == 5) {
      const double x = args[1].asNumber(), y = args[2].asNumber();
      const double width = args[3].asNumber(), height = args[4].asNumber();
      if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(width) || !std::isfinite(height) ||
          width < 0 || height < 0)
        throw std::runtime_error("Invalid text caret rectangle");
      caret = [NSValue valueWithRect:NSMakeRect(x, y, width, height)];
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      view.caretRect = caret;
      if (view.window.firstResponder == view)
        [view.inputContext invalidateCharacterCoordinates];
    });
    return jsi::Value::undefined();
  });
  bind(engine, "cursor", 2, [this](auto &rt, const auto *args, size_t) {
    surface(args[0]);
    const auto name = args[1].asString(rt).utf8(rt);
    dispatch_async(dispatch_get_main_queue(), ^{
      setCursor(name);
    });
    return jsi::Value::undefined();
  });
  bind(engine, "announce", 2, [this](auto &rt, const auto *args, size_t) {
    LCCompositorView *view = surface(args[0]).view;
    NSString *text = ns(args[1].asString(rt).utf8(rt));
    dispatch_async(dispatch_get_main_queue(), ^{
      announce(view, text);
    });
    return jsi::Value::undefined();
  });
}

void Application::bindCompositor(Engine &engine) {
  bind(engine, "readAsset", 1, [this](auto &rt, const auto *args, size_t) {
    const auto bytes = readFile(assetPath(bundle_.parent_path(), args[0].asString(rt).utf8(rt)));
    if (bytes.size() > size_t{32} * 1024 * 1024)
      throw std::runtime_error("Asset exceeds 32 MiB input limit");
    return jsi::Value(jsi::String::createFromUtf8(rt, bytes));
  });
  bind(engine, "loadImage", 2, [this](auto &rt, const auto *args, size_t) {
    auto &target = surface(args[0]);
    auto bitmap = decodeImage(assetPath(bundle_.parent_path(), args[1].asString(rt).utf8(rt)));
    const auto id = ++target.images;
    jsi::Object result(rt);
    result.setProperty(rt, "handle", double(id));
    result.setProperty(rt, "width", bitmap.width);
    result.setProperty(rt, "height", bitmap.height);
    result.setProperty(rt, "bytes", double(bitmap.width) * bitmap.height * 4);
    target.root->send(compositor::AddImage{id, bitmap.width, bitmap.height, std::move(bitmap.pixels)});
    return jsi::Value(std::move(result));
  });
  bind(engine, "compositorSend", 2, [this](auto &rt, const auto *args, size_t count) {
    compositor::Packet packet{.fields = numbers<double>(rt, args[1]), .commands = {}, .pixels = {}};
    if (!packet.fields.empty() && count > 2 && args[2].isObject()) {
      if (packet.fields[0] == commitKind)
        packet.commands = numbers<float>(rt, args[2]);
      else
        packet.pixels = numbers<std::uint8_t>(rt, args[2]);
    }
    auto message = compositor::decode(std::move(packet));
    if (!message)
      throw std::runtime_error("Invalid compositor message");
    surface(args[0]).root->send(std::move(*message));
    return jsi::Value::undefined();
  });
  bind(engine, "compositorResults", 1, [this](auto &rt, const auto *args, size_t) {
    const auto results = surface(args[0]).root->drain();
    if (results.empty())
      return jsi::Value::undefined();
    std::vector<double> fields;
    compositor::encode(results, fields);
    auto array = rt.global().getPropertyAsFunction(rt, "Float64Array").callAsConstructor(rt, double(fields.size()));
    auto buffer = array.asObject(rt).getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
    std::memcpy(buffer.data(rt), fields.data(), fields.size() * sizeof(double));
    return array;
  });
  bind(engine, "compositorRegions", 2, [this](auto &rt, const auto *args, size_t) {
    std::vector<compositor::RegionArea> regions;
    for (const auto row : rows<7>(numbers<double>(rt, args[1])))
      regions.push_back({.layer = checkedUnsigned(row[0]),
                         .viewport = NSMakeRect(row[1], row[2], row[3], row[4]),
                         .content = row[5],
                         .sideways = row[6] != 0});
    surface(args[0]).root->regions(std::move(regions));
    return jsi::Value::undefined();
  });
  bind(engine, "compositorFields", 3, [this](auto &rt, const auto *args, size_t) {
    std::vector<compositor::FieldPlace> fields;
    for (const auto row : rows<4>(numbers<double>(rt, args[2])))
      fields.push_back({.key = checkedUnsigned(row[0]), .layer = checkedUnsigned(row[1]), .x = row[2], .y = row[3]});
    surface(args[0]).root->place(static_cast<std::uint64_t>(args[1].asNumber()), std::move(fields));
    return jsi::Value::undefined();
  });
}

void Application::open(Engine &engine) {
  auto &rt = engine.runtime();
  auto bridge = rt.global().getPropertyAsObject(rt, "__ludicNative");
  bridge.setProperty(rt, "version", 1);
  bridge.setProperty(rt, "compositorVersion", 1);
  bridge.setProperty(rt, "drawVersion", 2);
  bridge.setProperty(rt, "textVersion", 2);
  bindWindow(engine);
  bindCompositor(engine);
  bindText(
      engine, [this](const jsi::Value &id) -> SurfaceText & { return surface(id).text; },
      [this](const TextRequest &request) { return shapeGlyphs(fonts_, request); });
  // Native test hooks are only installed for explicit qualification runs.
  if (test_)
    bindTest(engine);
  engine.load(bundle_);
  started_ = true;
}

void Application::close(Engine &engine) {
  if (started_ && (engine.layoutCount() != 0 || engine.nodeCount() != 0 || !surfaces_.empty()))
    engine.errors.emplace_back("Native root was not released before runtime shutdown");
  if (test_)
    std::cout << "Native app teardown: layouts=" << engine.layoutCount() << " nodes=" << engine.nodeCount()
              << " surfaces=" << surfaces_.size() << '\n'
              << std::flush;
  // Their listeners belong to the runtime. The main thread closes the windows that are left.
  surfaces_.clear();
}

/** Where the first text field shows now, in points of the surface, and its text. */
std::pair<NSPoint, NSString *> shownField(LCCompositorView *surface) {
  for (NSNumber *key in surface.hosts) {
    NSView *host = surface.hosts[key];
    NSTextField *field = (NSTextField *)surface.editors[key];
    [CATransaction flush];
    const auto moved = host.layer.sublayerTransform;
    return {NSMakePoint(host.frame.origin.x + field.frame.origin.x + moved.m41,
                        host.frame.origin.y + field.frame.origin.y + moved.m42),
            field.stringValue};
  }
  throw std::runtime_error("No text field");
}

/** Does to a surface what its user would do. False for a wheel that is left to the application. */
bool act(LCCompositorView *surface, const std::string &name, NSPoint at, double value) {
  if (name == "wheel") {
    CGEventRef turn = CGEventCreateScrollWheelEvent(nullptr, kCGScrollEventUnitPixel, 1, int(-value));
    if (turn == nullptr)
      return false;
    const bool taken = surface->root->wheel(at, [NSEvent eventWithCGEvent:turn]);
    CFRelease(turn);
    return taken;
  }
  if (name == "activate") {
    for (LCElement *element in surface.elements.allValues)
      if ([element.nodeInfo[@"role"] isEqual:@"button"])
        return [element accessibilityPerformPress];
    return false;
  }
  if (name == "type") {
    NSResponder *text = surface.window.firstResponder;
    if (![text isKindOfClass:NSTextView.class])
      return false;
    [(NSTextView *)text insertText:[NSString stringWithFormat:@"%C", unichar(value)]
                  replacementRange:NSMakeRange(NSNotFound, 0)];
    return true;
  }
  const auto type = name == "press"  ? NSEventTypeLeftMouseDown
                    : name == "drag" ? NSEventTypeLeftMouseDragged
                                     : NSEventTypeLeftMouseUp;
  NSEvent *event = [NSEvent mouseEventWithType:type
                                      location:[surface convertPoint:at toView:nil]
                                 modifierFlags:0
                                     timestamp:NSProcessInfo.processInfo.systemUptime
                                  windowNumber:surface.window.windowNumber
                                       context:nil
                                   eventNumber:0
                                    clickCount:1
                                      pressure:1];
  if (event == nil)
    return false;
  [surface.window sendEvent:event];
  return true;
}

void Application::bindTest(Engine &engine) {
  bind(engine, "inspectNative", 0, [this, &engine](auto &rt, const auto *, size_t) {
    jsi::Object info(rt);
    info.setProperty(rt, "layouts", double(engine.layoutCount()));
    info.setProperty(rt, "nodes", double(engine.nodeCount()));
    info.setProperty(rt, "surfaces", double(surfaces_.size()));
    return jsi::Value(std::move(info));
  });
  bind(engine, "testInput", 6, [this](auto &rt, const auto *args, size_t) {
    LCCompositorView *view = surface(args[0]).view;
    const auto name = args[1].asString(rt).utf8(rt);
    const auto at = NSMakePoint(args[2].asNumber(), args[3].asNumber());
    const double value = args[4].asNumber(), delay = args[5].asNumber();
    bool taken = true;
    if (delay > 0)
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(delay * NSEC_PER_MSEC)),
                     dispatch_get_main_queue(), ^{
                       if (view->root)
                         act(view, name, at, value);
                     });
    else
      onMain([&] { taken = act(view, name, at, value); });
    return jsi::Value(taken);
  });
  bind(engine, "testField", 1, [this](auto &rt, const auto *args, size_t) {
    LCCompositorView *view = surface(args[0]).view;
    std::pair<NSPoint, NSString *> field{NSZeroPoint, @""};
    onMain([&] { field = shownField(view); });
    jsi::Object result(rt);
    result.setProperty(rt, "x", field.first.x);
    result.setProperty(rt, "y", field.first.y);
    const char *text = field.second.UTF8String;
    result.setProperty(rt, "text", jsi::String::createFromUtf8(rt, text == nullptr ? "" : text));
    return jsi::Value(std::move(result));
  });
  bind(engine, "testQuit", 0, [](auto &, const auto *, size_t) {
    dispatch_async(dispatch_get_main_queue(), ^{
      [NSApp terminate:nil];
    });
    return jsi::Value::undefined();
  });
}

/** Seconds that an application that is asked to end may stay busy before it is interrupted, each time. */
constexpr NSTimeInterval patience = 5;

int run(int argc, const char **argv) {
  [NSApplication sharedApplication];
  [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
  const bool test = argc > 2 && std::string(argv[2]) == "--test";
  LCScriptDelegate *delegate = [[LCScriptDelegate alloc] init];
  NSApp.delegate = delegate;
  installMenu();
  Application application(delegate,
                          argc > 1 ? std::filesystem::path(argv[1])
                                   : std::filesystem::path(NSBundle.mainBundle.resourcePath.UTF8String) / "app.hbc",
                          test);
  std::vector<std::string> errors;
  __block std::weak_ptr<ScriptThread> running;
  // A block would copy the object itself.
  Application *const shared = &application;
  delegate.quit = ^{
    if (const auto thread = running.lock()) {
      thread->post([shared](Engine &engine) { shared->quit(engine); });
      thread->stop();
    }
    // Until its thread has ended: what runs after one interruption can be stuck as well.
    NSTimer *impatient = [NSTimer timerWithTimeInterval:patience
                                                repeats:YES
                                                  block:^(NSTimer *) {
                                                    if (const auto thread = running.lock())
                                                      thread->interrupt();
                                                  }];
    [NSRunLoop.mainRunLoop addTimer:impatient forMode:NSRunLoopCommonModes];
  };
  // Everything that a thread's start uses has to be there before it.
  std::promise<ScriptThread *> made;
  auto thread = std::make_shared<ScriptThread>(ScriptThread::Options{
      .open =
          [&, ready = made.get_future().share()](Engine &engine) {
            application.thread = ready.get();
            application.open(engine);
          },
      .close = [&](Engine &engine) { application.close(engine); },
      .ended =
          [&](std::vector<std::string> all) {
            errors = std::move(all);
            dispatch_async(dispatch_get_main_queue(), ^{
              [NSApp stop:nil];
              // It looks only after the next event.
              NSEvent *last = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                                 location:NSZeroPoint
                                            modifierFlags:0
                                                timestamp:0
                                             windowNumber:0
                                                  context:nil
                                                  subtype:0
                                                    data1:0
                                                    data2:0];
              if (last != nil)
                [NSApp postEvent:last atStart:YES];
            });
          }});
  running = thread;
  made.set_value(thread.get());
  [NSApp run];
  // The application has ended, so nothing uses the windows that it left.
  thread.reset();
  application.thread = nullptr;
  size_t left = 0;
  for (NSWindow *window in [NSApp.windows copy]) {
    if (![window.contentView isKindOfClass:LCCompositorView.class])
      continue;
    LCCompositorView *view = window.contentView;
    [view dispose];
    window.delegate = nil;
    window.contentView = nil;
    [window close];
    left++;
  }
  NSApp.delegate = nil;
  if (test)
    std::cout << "Native host cleanup: closed " << left << " windows\n" << std::flush;
  return errors.empty() ? 0 : 1;
}
} // namespace

int main(int argc, const char **argv) {
  @autoreleasepool {
    try {
      return run(argc, argv);
    } catch (const std::exception &error) {
      std::cerr << error.what() << '\n';
      return 1;
    }
  }
}
