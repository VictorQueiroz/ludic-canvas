// A macOS host that draws with the compositor of native/compositor, on a thread of its own. The window scrolls
// by itself, and its text fields move together with the picture. macos.mm is the host that draws with Skia.
#include "app.hpp"
#include "compositor/macos/window-root.hpp"
#include "compositor/wire.hpp"
#include "engine.hpp"
#include <cstring>
#include <iostream>

using namespace lc;

@interface LCCompositorView : LCView {
@public
  std::unique_ptr<compositor::WindowRoot> root;
  uint32_t nextImage;
}
/** Cuts off the field it contains, and moves with the pictures. */
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, NSView *> *hosts;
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
  if (root && self.window)
    root->scale(self.window.backingScaleFactor);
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
  [super dispose];
  root.reset();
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

/** Where the first text field shows now, in points of the surface. */
NSPoint shownField(LCCompositorView *surface) {
  for (NSNumber *key in surface.hosts) {
    NSView *host = surface.hosts[key], *field = surface.editors[key];
    [CATransaction flush];
    const auto moved = host.layer.sublayerTransform;
    return NSMakePoint(host.frame.origin.x + field.frame.origin.x + moved.m41,
                       host.frame.origin.y + field.frame.origin.y + moved.m42);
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
} // namespace

int main(int argc, const char **argv) {
  @autoreleasepool {
    try {
      [NSApplication sharedApplication];
      [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
      Engine engine;
      LCDelegate *delegate = [[LCDelegate alloc] init];
      delegate.engine = &engine;
      NSApp.delegate = delegate;
      NSMutableDictionary<NSNumber *, LCCompositorView *> *surfaces = [NSMutableDictionary dictionary];
      NSMutableArray<NSWindow *> *windows = [NSMutableArray array];
      const bool test = argc > 2 && std::string(argv[2]) == "--test";
      auto finish = [&] {
        // JSI exceptions and callbacks must die while their runtime is alive.
        try {
          engine.shutdown();
        } catch (const std::exception &error) {
          engine.errors.emplace_back(error.what());
          std::cerr << error.what() << '\n';
        }
        for (LCCompositorView *surface in surfaces.allValues)
          [surface dispose];
        for (NSWindow *window in windows) {
          window.delegate = nil;
          window.contentView = nil;
          [window close];
        }
        [surfaces removeAllObjects];
        [windows removeAllObjects];
        NSApp.delegate = nil;
        if (test)
          std::cout << "Native host cleanup: layouts=" << engine.layoutCount()
                    << " nodes=" << engine.nodeCount() << " surfaces=" << surfaces.count << '\n'
                    << std::flush;
      };
      try {
        const auto bundle =
            argc > 1 ? std::filesystem::path(argv[1])
                     : std::filesystem::path(NSBundle.mainBundle.resourcePath.UTF8String) / "app.hbc";
        const auto assets = bundle.parent_path();
        // Two files of one copy of ANGLE, or one that holds both.
        const auto libraries = std::filesystem::path(NSBundle.mainBundle.privateFrameworksPath.UTF8String);
        const auto egl = (libraries / "libEGL.dylib").string();
        const auto separate = libraries / "libGLESv2.dylib";
        const auto gles = std::filesystem::exists(separate) ? separate.string() : egl;
        auto &rt = engine.runtime();
        auto bridge = rt.global().getPropertyAsObject(rt, "__ludicNative");
        bridge.setProperty(rt, "version", 1);
        bridge.setProperty(rt, "compositorVersion", 1);
        uint32_t nextSurface = 0;
        auto view = [&](const jsi::Value &id) -> LCCompositorView * {
          auto v = surfaces[@(id.asNumber())];
          if (!v)
            throw std::runtime_error("Surface destroyed or unknown");
          return v;
        };
        engine.bind("textCaret", 1, [&](auto &, const auto &, const auto *args, size_t count) {
          LCCompositorView *v = view(args[0]);
          if (count == 1) {
            v.caretRect = nil;
          } else if (count == 5) {
            const double x = args[1].asNumber(), y = args[2].asNumber();
            const double width = args[3].asNumber(), height = args[4].asNumber();
            if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(width) ||
                !std::isfinite(height) || width < 0 || height < 0)
              throw std::runtime_error("Invalid text caret rectangle");
            v.caretRect = [NSValue valueWithRect:NSMakeRect(x, y, width, height)];
          } else {
            throw std::runtime_error("Expected a surface and optional text caret rectangle");
          }
          if (v.window.firstResponder == v)
            [v.inputContext invalidateCharacterCoordinates];
          return jsi::Value::undefined();
        });
        engine.bind("readAsset", 1, [&](auto &rt, const auto &, const auto *args, size_t) {
          const auto bytes = readFile(assetPath(assets, args[0].asString(rt).utf8(rt)));
          if (bytes.size() > size_t{32} * 1024 * 1024)
            throw std::runtime_error("Asset exceeds 32 MiB input limit");
          return jsi::Value(jsi::String::createFromUtf8(rt, bytes));
        });
        engine.bind("createSurface", 3, [&](auto &rt, const auto &, const auto *args, size_t) {
          double w = args[1].asNumber(), h = args[2].asNumber();
          if (!std::isfinite(w) || !std::isfinite(h) || w <= 0 || h <= 0 || w > 8192 || h > 8192)
            throw std::runtime_error("Invalid window dimensions");
          LCCompositorView *surface = [[LCCompositorView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
          surface->engine = &engine;
          surface->root = std::make_unique<compositor::WindowRoot>(
              surface, compositor::RootOptions{egl, gles, [&engine] { return engine.now(); }});
          NSWindow *window = makeWindow(ns(args[0].asString(rt).utf8(rt)), surface, delegate);
          const auto id = ++nextSurface;
          surfaces[@(id)] = surface;
          [windows addObject:window];
          surface->root->scale(window.backingScaleFactor);
          [window center];
          [window makeKeyAndOrderFront:nil];
          return jsi::Value(double(id));
        });
        engine.bind("size", 1, [&](auto &rt, const auto &, const auto *args, size_t) {
          auto v = view(args[0]);
          jsi::Object size(rt);
          size.setProperty(rt, "width", v.bounds.size.width);
          size.setProperty(rt, "height", v.bounds.size.height);
          size.setProperty(rt, "scale", v.window.backingScaleFactor ?: 1);
          return jsi::Value(std::move(size));
        });
        engine.bind("listen", 2, [&](auto &rt, const auto &, const auto *args, size_t) {
          auto v = view(args[0]);
          if (args[1].isNull())
            v->listener.reset();
          else
            v->listener = std::make_shared<jsi::Function>(args[1].asObject(rt).asFunction(rt));
          return jsi::Value::undefined();
        });
        engine.bind("semantics", 2, [&](auto &rt, const auto &, const auto *args, size_t) {
          auto buffer = args[1].asObject(rt).getArrayBuffer(rt);
          auto v = view(args[0]);
          auto nodes = applySemanticDelta(v.semantics, {buffer.data(rt), buffer.size(rt)});
          [v sync:nodes];
          return jsi::Value::undefined();
        });
        engine.bind("focus", 2, [&](auto &, const auto &, const auto *args, size_t) {
          return jsi::Value(bool([view(args[0]) focusKey:args[1].asNumber()]));
        });
        engine.bind("selectEditor", 2, [&](auto &, const auto &, const auto *args, size_t) {
          return jsi::Value(bool([view(args[0]) selectEditor:args[1].asNumber()]));
        });
        engine.bind("cursor", 2, [&](auto &rt, const auto &, const auto *args, size_t) {
          view(args[0]);
          const auto name = args[1].asString(rt).utf8(rt);
          setCursor(name);
          return jsi::Value::undefined();
        });
        engine.bind("announce", 2, [&](auto &rt, const auto &, const auto *args, size_t) {
          announce(view(args[0]), ns(args[1].asString(rt).utf8(rt)));
          return jsi::Value::undefined();
        });
        engine.bind("loadImage", 2, [&](auto &rt, const auto &, const auto *args, size_t) {
          auto v = view(args[0]);
          auto bitmap = decodeImage(assetPath(assets, args[1].asString(rt).utf8(rt)));
          const auto id = ++v->nextImage;
          jsi::Object result(rt);
          result.setProperty(rt, "handle", double(id));
          result.setProperty(rt, "width", bitmap.width);
          result.setProperty(rt, "height", bitmap.height);
          result.setProperty(rt, "bytes", double(bitmap.width) * bitmap.height * 4);
          v->root->send(compositor::AddImage{id, bitmap.width, bitmap.height, std::move(bitmap.pixels)});
          return jsi::Value(std::move(result));
        });
        engine.bind("compositorSend", 3, [&](auto &rt, const auto &, const auto *args, size_t count) {
          auto v = view(args[0]);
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
          v->root->send(std::move(*message));
          return jsi::Value::undefined();
        });
        engine.bind("compositorResults", 1, [&](auto &rt, const auto &, const auto *args, size_t) {
          const auto results = view(args[0])->root->drain();
          if (results.empty())
            return jsi::Value::undefined();
          std::vector<double> fields;
          compositor::encode(results, fields);
          auto array = rt.global().getPropertyAsFunction(rt, "Float64Array").callAsConstructor(rt, double(fields.size()));
          auto buffer = array.asObject(rt).getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
          std::memcpy(buffer.data(rt), fields.data(), fields.size() * sizeof(double));
          return array;
        });
        engine.bind("compositorRegions", 2, [&](auto &rt, const auto &, const auto *args, size_t) {
          auto v = view(args[0]);
          std::vector<compositor::RegionArea> regions;
          for (const auto row : rows<7>(numbers<double>(rt, args[1])))
            regions.push_back({.layer = checkedUnsigned(row[0]),
                               .viewport = NSMakeRect(row[1], row[2], row[3], row[4]),
                               .content = row[5],
                               .sideways = row[6] != 0});
          v->root->regions(std::move(regions));
          return jsi::Value::undefined();
        });
        engine.bind("compositorFields", 3, [&](auto &rt, const auto &, const auto *args, size_t) {
          auto v = view(args[0]);
          std::vector<compositor::FieldPlace> fields;
          for (const auto row : rows<4>(numbers<double>(rt, args[2])))
            fields.push_back(
                {.key = checkedUnsigned(row[0]), .layer = checkedUnsigned(row[1]), .x = row[2], .y = row[3]});
          v->root->place(static_cast<std::uint64_t>(args[1].asNumber()), std::move(fields));
          return jsi::Value::undefined();
        });
        engine.bind("destroySurface", 1, [&](auto &, const auto &, const auto *args, size_t) {
          auto v = view(args[0]);
          NSWindow *window = v.window;
          [v dispose];
          [window close];
          window.contentView = nil;
          [windows removeObject:window];
          [surfaces removeObjectForKey:@(args[0].asNumber())];
          return jsi::Value::undefined();
        });
        // Native test hooks are only installed for explicit qualification runs.
        if (test)
          engine.bind("inspectNative", 0, [&](auto &rt, const auto &, const auto *, size_t) {
            jsi::Object info(rt);
            info.setProperty(rt, "layouts", double(engine.layoutCount()));
            info.setProperty(rt, "nodes", double(engine.nodeCount()));
            info.setProperty(rt, "surfaces", double(surfaces.count));
            return jsi::Value(std::move(info));
          });
        if (test) {
          engine.bind("testInput", 5, [&](auto &rt, const auto &, const auto *args, size_t) {
            return jsi::Value(act(view(args[0]), args[1].asString(rt).utf8(rt),
                                  NSMakePoint(args[2].asNumber(), args[3].asNumber()), args[4].asNumber()));
          });
          engine.bind("testField", 1, [&](auto &rt, const auto &, const auto *args, size_t) {
            const auto at = shownField(view(args[0]));
            return jsi::Value(jsi::Array::createWithElements(rt, at.x, at.y));
          });
        }
        engine.load(bundle);
        installMenu();
        __block bool stopped = false;
        Engine *pumpingEngine = &engine;
        NSTimer *timer =
            [NSTimer scheduledTimerWithTimeInterval:1.0 / 120
                                            repeats:YES
                                              block:^(NSTimer *) {
                                                if (stopped)
                                                  return;
                                                try {
                                                  pumpingEngine->pump();
                                                } catch (const std::exception &error) {
                                                  pumpingEngine->errors.emplace_back(error.what());
                                                  std::cerr << error.what() << '\n';
                                                  stopped = true;
                                                  stopApplication();
                                                }
                                              }];
        [NSApp activateIgnoringOtherApps:YES];
        [NSApp run];
        stopped = true;
        [timer invalidate];
        if (test) {
          std::cout << "Native app teardown: layouts=" << engine.layoutCount()
                    << " nodes=" << engine.nodeCount() << " surfaces=" << surfaces.count << '\n'
                    << std::flush;
          if (engine.layoutCount() || engine.nodeCount() || surfaces.count)
            engine.errors.emplace_back("Native root was not released before runtime shutdown");
        }
        finish();
        return engine.errors.empty() ? 0 : 1;
      } catch (const std::exception &error) {
        // Catch before Engine unwinds: JSError retains a runtime-owned JS value.
        std::cerr << error.what() << '\n';
        finish();
        return 1;
      }
    } catch (const std::exception &error) {
      std::cerr << error.what() << '\n';
      return 1;
    }
  }
}

