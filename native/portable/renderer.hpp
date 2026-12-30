#pragma once
#include "display-list.hpp"
#include "include/core/SkCanvas.h"
#include "include/core/SkImage.h"
#include "include/effects/SkRuntimeEffect.h"

namespace lc {
using SkiaList = DisplayList<sk_sp<SkImage>>;

class SkiaRenderer {
public:
  SkiaRenderer();
  void draw(SkCanvas *canvas, const SkiaList &list, double time);

private:
  sk_sp<SkRuntimeEffect> glyph_, image_, glow_, surface_;
};
} // namespace lc
