#include "macos.hpp"
#include "app.hpp"
#include "engine.hpp"
#include "include/core/SkPixmap.h"
#include "include/core/SkSurface.h"
#include "include/gpu/ganesh/GrBackendSurface.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendContext.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSurface.h"
#include "include/gpu/ganesh/mtl/GrMtlDirectContext.h"
#include "renderer.hpp"
#include "text-bindings.hpp"
#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <algorithm>
#include <cstring>
#include <iostream>

using namespace lc;

@implementation LCSkiaView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (self) {
    self.layer = [CAMetalLayer layer];
    self.device = MTLCreateSystemDefaultDevice();
    if (!self.device)
      throw std::runtime_error("Metal device unavailable");
    self.queue = [self.device newCommandQueue];
    CAMetalLayer *layer = (CAMetalLayer *)self.layer;
    layer.device = self.device;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = NO;
    layer.opaque = YES;
    GrMtlBackendContext backend;
    backend.fDevice.retain((__bridge GrMTLHandle)self.device);
    backend.fQueue.retain((__bridge GrMTLHandle)self.queue);
    context = GrDirectContexts::MakeMetal(backend);
    if (!context)
      throw std::runtime_error("Cannot create Skia Metal context");
    renderer = std::make_unique<SkiaRenderer>();
  }
  return self;
}
- (void)present {
  if (!context || self.bounds.size.width <= 0 || self.bounds.size.height <= 0 || logicalWidth <= 0 ||
      logicalHeight <= 0)
    return;
  CAMetalLayer *layer = (CAMetalLayer *)self.layer;
  const CGFloat backing = self.window.backingScaleFactor;
  const CGFloat scale = backing != 0 ? backing : 1;
  layer.contentsScale = scale;
  layer.drawableSize = CGSizeMake(self.bounds.size.width * scale, self.bounds.size.height * scale);
  id<CAMetalDrawable> drawable = [layer nextDrawable];
  if (!drawable)
    return;
  GrMtlTextureInfo texture;
  texture.fTexture.retain((__bridge GrMTLHandle)drawable.texture);
  auto target =
      GrBackendRenderTargets::MakeMtl((int)drawable.texture.width, (int)drawable.texture.height, texture);
  auto surface = SkSurfaces::WrapBackendRenderTarget(context.get(), target, kTopLeft_GrSurfaceOrigin,
                                                     kBGRA_8888_SkColorType, nullptr, nullptr);
  if (!surface)
    throw std::runtime_error("Cannot wrap Metal drawable");
  auto *canvas = surface->getCanvas();
  canvas->clear(SkColorSetRGB(16, 22, 32));
  canvas->scale(static_cast<float>(drawable.texture.width) / logicalWidth,
                static_cast<float>(drawable.texture.height) / logicalHeight);
  renderer->draw(canvas, displayList, frameTime);
  context->flushAndSubmit(surface.get());
  id<MTLCommandBuffer> buffer = [self.queue commandBuffer];
  [buffer presentDrawable:drawable];
  [buffer commit];
}
- (void)dispose {
  [super dispose];
  displayList.clear();
  textRuns.clear();
  images.clear();
  if (context) {
    context->flushAndSubmit();
    context.reset();
  }
  renderer.reset();
}
@end

static uint32_t checkedUnsigned(double value) {
  if (!std::isfinite(value) || value < 0 || value > UINT32_MAX || std::floor(value) != value)
    throw std::runtime_error("Invalid draw offset, length or resource handle");
  return static_cast<uint32_t>(value);
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    try {
      [NSApplication sharedApplication];
      [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
      Engine engine;
      LCDelegate *delegate = [[LCDelegate alloc] init];
      delegate.engine = &engine;
      NSApp.delegate = delegate;
      NSMutableDictionary<NSNumber *, LCSkiaView *> *surfaces = [NSMutableDictionary dictionary];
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
        for (LCSkiaView *surface in surfaces.allValues)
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
        auto &rt = engine.runtime();
        auto bridge = rt.global().getPropertyAsObject(rt, "__ludicNative");
        bridge.setProperty(rt, "arcVersion", 1);
        bridge.setProperty(rt, "version", 1);
        bridge.setProperty(rt, "surfaceVersion", 1);
        bridge.setProperty(rt, "drawVersion", 2);
        bridge.setProperty(rt, "textVersion", 2);
        uint32_t nextSurface = 0;
        auto view = [&](const jsi::Value &id) -> LCSkiaView * {
          auto v = surfaces[@(id.asNumber())];
          if (!v)
            throw std::runtime_error("Surface destroyed or unknown");
          return v;
        };
        bindText(engine, [view](const jsi::Value &id) -> TextStore & { return view(id)->textRuns; });
        engine.bind("textCaret", 1, [&](auto &, const auto &, const auto *args, size_t count) {
          LCSkiaView *v = view(args[0]);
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
          LCSkiaView *surface = [[LCSkiaView alloc] initWithFrame:NSMakeRect(0, 0, w, h)];
          surface->engine = &engine;
          NSWindow *window = makeWindow(ns(args[0].asString(rt).utf8(rt)), surface, delegate);
          const auto id = ++nextSurface;
          surfaces[@(id)] = surface;
          [windows addObject:window];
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
          const auto bitmap = decodeImage(assetPath(assets, args[1].asString(rt).utf8(rt)));
          auto image = SkImages::RasterFromPixmapCopy(
              SkPixmap(SkImageInfo::Make(bitmap.width, bitmap.height, kRGBA_8888_SkColorType, kPremul_SkAlphaType),
                       bitmap.pixels.data(), static_cast<size_t>(bitmap.width) * 4));
          if (!image)
            throw std::runtime_error("Cannot create image");
          const auto id = ++v->nextImage;
          v->images[id] = image;
          jsi::Object result(rt);
          result.setProperty(rt, "handle", double(id));
          result.setProperty(rt, "width", image->width());
          result.setProperty(rt, "height", image->height());
          result.setProperty(rt, "bytes", double(image->width()) * image->height() * 4);
          return jsi::Value(std::move(result));
        });
        engine.bind("releaseImage", 2, [&](auto &, const auto &, const auto *args, size_t) {
          view(args[0])->images.erase(args[1].asNumber());
          return jsi::Value::undefined();
        });
        engine.bind("submit", 6, [&](auto &rt, const auto &, const auto *args, size_t count) {
          auto v = view(args[0]);
          try {
            const double version = count >= 7 ? args[6].asNumber() : 1;
            if (version != 1 && version != 2)
              throw std::runtime_error("Unsupported draw protocol");
            auto array = args[1].asObject(rt);
            auto buffer = array.getPropertyAsObject(rt, "buffer").getArrayBuffer(rt);
            const auto offset = checkedUnsigned(array.getProperty(rt, "byteOffset").asNumber());
            const auto bytes = checkedUnsigned(array.getProperty(rt, "byteLength").asNumber());
            if (offset > buffer.size(rt) || bytes > buffer.size(rt) - offset ||
                bytes % (24 * sizeof(float)) || bytes > 64 * 1024 * 1024)
              throw std::runtime_error("Invalid draw buffer");
            std::vector<float> commands(bytes / sizeof(float));
            if (bytes)
              std::memcpy(commands.data(), buffer.data(rt) + offset, bytes);
            auto resources = args[2].asObject(rt).asArray(rt);
            const auto length = resources.size(rt);
            if (length > 0x1000000)
              throw std::runtime_error("Oversized draw resource table");
            std::vector<uint32_t> ids;
            ids.reserve(length);
            for (size_t i = 0; i < length; ++i)
              ids.push_back(checkedUnsigned(resources.getValueAtIndex(rt, i).asNumber()));
            const float width = args[3].asNumber(), height = args[4].asNumber();
            const double time = args[5].asNumber();
            if (!std::isfinite(width) || !std::isfinite(height) || !std::isfinite(time))
              throw std::runtime_error("Invalid drawing dimensions or time");
            v->displayList.submit(static_cast<int>(version), commands, ids, v->images, v->textRuns.runs());
            v->logicalWidth = width;
            v->logicalHeight = height;
            v->frameTime = time;
            [v present];
          } catch (...) {
            v->displayList.clear();
            throw;
          }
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

