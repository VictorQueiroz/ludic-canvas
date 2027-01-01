#pragma once
#include "renderer.hpp"
#include "view.hpp"
#include "include/gpu/ganesh/GrDirectContext.h"
#import <Metal/Metal.h>

@interface LCSkiaView : LCView {
@public
  std::unique_ptr<SkiaRenderer> renderer;
  sk_sp<GrDirectContext> context;
  SkiaList displayList;
  TextStore textRuns;
  std::unordered_map<uint32_t, sk_sp<SkImage>> images;
  uint32_t nextImage;
  double frameTime;
  float logicalWidth, logicalHeight;
}
@property(nonatomic, strong) id<MTLDevice> device;
@property(nonatomic, strong) id<MTLCommandQueue> queue;
- (void)present;
@end
