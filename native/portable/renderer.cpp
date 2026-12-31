#include "renderer.hpp"
#include "include/core/SkColor.h"
#include "include/core/SkRRect.h"
#include "include/core/SkSamplingOptions.h"
#include "include/effects/SkDashPathEffect.h"
#include "include/effects/SkGradient.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>
#include <stdexcept>

namespace lc {
static sk_sp<SkRuntimeEffect> effect(const char *source) {
  auto result = SkRuntimeEffect::MakeForShader(SkString(source));
  if (!result.effect)
    throw std::runtime_error(result.errorText.c_str());
  return result.effect;
}
SkiaRenderer::SkiaRenderer() {
  glyph_ = effect(R"SK(uniform shader atlas; uniform float4 color; uniform float range; uniform float weight;
half4 main(float2 p) { float3 s = atlas.eval(p).rgb; float median = max(min(s.r,s.g),min(max(s.r,s.g),s.b)); return half4(color * clamp((median - 0.5 + weight) * range + 0.5, 0.0, 1.0)); })SK");
  image_ =
      effect(R"SK(uniform shader image; uniform float4 tint; uniform float desaturate; uniform float darken;
half4 main(float2 p) { half4 c = image.eval(p); float gray = dot(c.rgb, float3(0.299,0.587,0.114)); c.rgb = mix(c.rgb, half3(gray), desaturate) * (1.0 - darken); return c * half4(tint); })SK");
  glow_ = effect(
      R"SK(uniform float2 center; uniform float2 radius; uniform float4 color; uniform float falloff; uniform float linearProfile; uniform float pulse;
half4 main(float2 p) { float2 q = (p-center)/radius; float r2 = dot(q,q); float a = linearProfile > 0.5 ? max(0.0,1.0-sqrt(r2)) : exp(-r2*falloff)*(1.0-smoothstep(0.7,1.0,sqrt(r2))); return half4(color*a*pulse); })SK");
  // Same mirror, distance and inside-stroke rules as the browser batches.
  surface_ = effect(R"SK(
uniform float2 center;
uniform float2 extent;
uniform float4 radii;
uniform float4 first;
uniform float4 last;
uniform float kinds;
uniform float omitted;
uniform float stroke;

half4 main(float2 pos) {
  float2 local = pos - center;
  bool right = local.x > 0.0;
  bool bottom = local.y > 0.0;
  float2 pair = bottom ? radii.zw : radii.xy;
  float r = right ? pair.y : pair.x;
  float divisor = (bottom ? 16.0 : 1.0) * (right ? 4.0 : 1.0);
  float kind = mod(floor(kinds / divisor), 4.0);
  bool xBorder = mod(floor(omitted / (right ? 2.0 : 8.0)), 2.0) < 1.0;
  bool yBorder = mod(floor(omitted / (bottom ? 4.0 : 1.0)), 2.0) < 1.0;
  float2 p = extent - abs(local);
  float inside = min(p.x,p.y);
  if (kind >= 2.0 && r > 0.0) {
    if (kind == 3.0) {
      p = p.yx;
      bool swapBorder = xBorder;
      xBorder = yBorder;
      yBorder = swapBorder;
    }
    float arc = length(max(float2(p.x+r,r-p.y),float2(0.0))) - r;
    inside = min(arc,p.x+r);
    if (stroke <= 0.0 || yBorder) inside = min(inside,p.y);
    if (p.y < r) p.y = min(p.y,arc);
    p.x = arc;
  } else if (r > 0.0 && max(p.x,p.y) < r) {
    inside = kind == 0.0 ? r - length(float2(r)-p) : min(inside,length(p)-r);
    p = float2(inside);
  }
  float coverage = clamp(0.5 + inside,0.0,1.0);
  if (stroke > 0.0) {
    if (!xBorder && !yBorder) return half4(0.0);
    float inset = xBorder && yBorder ? min(p.x,p.y) : xBorder ? p.x : p.y;
    coverage *= clamp(0.5 + stroke - inset,0.0,1.0);
  }
  float t = clamp(0.5 + local.y / (max(2.0 * extent.y,0.00001)),0.0,1.0);
  return half4(mix(first,last,t) * coverage);
}
)SK");
}
static SkColor4f color(const float *c) {
  const auto a = c[3];
  return {a > 0 ? c[0] / a : 0, a > 0 ? c[1] / a : 0, a > 0 ? c[2] / a : 0, a};
}
void SkiaRenderer::draw(SkCanvas *canvas, const SkiaList &list, double time) {
  const auto &commands = list.commands();
  constexpr size_t stride = 24;
  SkAutoCanvasRestore restore(canvas, true);
  std::vector<int> scopes;
  canvas->save();
  for (size_t i = 0; i < commands.size(); i += stride) {
    const auto *p = &commands[i + 1];
    const auto op = static_cast<int>(commands[i]);
    if (op == 8) {
      SkAutoCanvasRestore textScope(canvas, true);
      canvas->translate(p[1],p[2]);
      canvas->scale(p[3],p[3]);
      SkPaint normal, emphasis;
      normal.setColor4f(color(p+4));
      emphasis.setColor4f(color(p+8));
      list.text().at(static_cast<uint32_t>(p[0]))->paint(*canvas, normal, emphasis, static_cast<uint32_t>(p[13]));
      continue;
    }
    if (op == 9) {
      scopes.push_back(canvas->save());
      const float ax = p[5] * p[3], ay = p[6] * p[4];
      canvas->translate(p[1] + p[8] + ax, p[2] + p[9] + ay);
      canvas->rotate(p[12] * (180.f / std::numbers::pi_v<float>));
      canvas->scale(p[10], p[11]);
      canvas->translate(-ax, -ay);
      if (p[14] != 0) {
        const auto bounds = SkRect::MakeWH(std::max(0.f, p[3]), std::max(0.f, p[4]));
        const float radius = std::max(0.f, p[13]);
        canvas->clipRRect(SkRRect::MakeRectXY(bounds, radius, radius), true);
      }
      if (p[7] < 1)
        canvas->saveLayerAlphaf(nullptr, std::max(0.f, p[7]));
      // Local clip resets replace only their own save, never the inherited clip.
      canvas->save();
      continue;
    }
    if (op == 11) {
      canvas->restoreToCount(scopes.back());
      scopes.pop_back();
      continue;
    }
    if (op == 7) {
      canvas->restore();
      canvas->save();
      if (p[0] != 0)
        canvas->clipRect(SkRect::MakeXYWH(p[1], p[2], p[3], p[4]));
      continue;
    }
    SkPaint paint;
    paint.setAntiAlias(true);
    paint.setColor4f(color(p + 4));
    auto rect = SkRect::MakeXYWH(p[0], p[1], std::max(0.f, p[2]), std::max(0.f, p[3]));
    const float *shape = p + (op == 2 ? 13 : 10);
    if (op <= 2 && list.version() == 2 && shape[0] >= 4096) {
      const auto flags = static_cast<uint32_t>(shape[0]);
      const float *bottom = op == 2 ? p + 8 : p + 4;
      SkRuntimeShaderBuilder builder(surface_);
      builder.uniform("center") = SkV2{rect.centerX(), rect.centerY()};
      builder.uniform("extent") = SkV2{p[2] / 2, p[3] / 2};
      builder.uniform("radii") = SkV4{shape[1], shape[2], shape[3], shape[4]};
      builder.uniform("first") = SkV4{p[4], p[5], p[6], p[7]};
      builder.uniform("last") = SkV4{bottom[0], bottom[1], bottom[2], bottom[3]};
      builder.uniform("kinds") = static_cast<float>(flags & 255);
      builder.uniform("omitted") = static_cast<float>((flags >> 8) & 15);
      builder.uniform("stroke") = op == 1 ? p[9] : 0.f;
      rect.outset(shape[5] + 1, shape[6] + 1);
      paint.setColor(SK_ColorWHITE);
      paint.setShader(builder.makeShader());
      canvas->drawRect(rect, paint);
      continue;
    }
    switch (op) {
    case 0:
      canvas->drawRoundRect(rect, p[8], p[8], paint);
      break;
    case 1: {
      if (p[9] <= 0)
        break;
      paint.setStyle(SkPaint::kStroke_Style);
      paint.setStrokeWidth(p[9]);
      rect.inset(p[9] / 2, p[9] / 2);
      // Arc version 1: a positive sweep on an untreated ring. Rasterize the
      // stroke after applying the complete layer transform, including subpixels.
      if (list.version() == 2 && p[10] == 0 && p[12] > 0 && p[12] <= 360) {
        paint.setStrokeCap(SkPaint::kRound_Cap);
        canvas->drawArc(rect, p[11], p[12], false, paint);
        break;
      }
      canvas->drawRoundRect(rect, std::max(0.f, p[8] - p[9] / 2), std::max(0.f, p[8] - p[9] / 2), paint);
      break;
    }
    case 2: {
      const std::array<SkPoint, 2> points{SkPoint{p[0], p[1]}, SkPoint{p[0], p[1] + p[3]}};
      const std::array<SkColor4f, 2> colors{color(p + 4), color(p + 8)};
      paint.setColor(SK_ColorWHITE);
      paint.setShader(
          SkShaders::LinearGradient(points.data(), SkGradient(SkGradient::Colors(colors, SkTileMode::kClamp),
                                                       {SkGradient::Interpolation::InPremul::kYes})));
      canvas->drawRoundRect(rect, p[12], p[12], paint);
      break;
    }
    case 3:
    case 4: {
      const auto &image = list.images().at(static_cast<size_t>(p[12]));
      if (p[2] <= 0 || p[3] <= 0 || p[8] == p[10] || p[9] == p[11])
        break;
      // Map image pixel coordinates into the destination, preserving UV flips.
      const auto width = static_cast<float>(image->width()), height = static_cast<float>(image->height());
      const float sx = p[2] / ((p[10] - p[8]) * width), sy = p[3] / ((p[11] - p[9]) * height);
      SkMatrix matrix;
      matrix.setScaleTranslate(sx, sy, p[0] - p[8] * width * sx, p[1] - p[9] * height * sy);
      SkRuntimeShaderBuilder builder(op == 4 ? glyph_ : image_);
      if (op == 4) {
        builder.child("atlas") = image->makeRawShader(SkTileMode::kClamp, SkTileMode::kClamp,
                                                      SkSamplingOptions(SkFilterMode::kLinear), &matrix);
        builder.uniform("color") = SkV4{p[4], p[5], p[6], p[7]};
        builder.uniform("range") = p[13];
        builder.uniform("weight") = p[14];
      } else {
        builder.child("image") = image->makeShader(SkTileMode::kClamp, SkTileMode::kClamp,
                                                   SkSamplingOptions(SkFilterMode::kLinear), &matrix);
        builder.uniform("tint") = SkV4{p[4], p[5], p[6], p[7]};
        builder.uniform("desaturate") = p[14];
        builder.uniform("darken") = p[15];
      }
      paint.setColor(SK_ColorWHITE);
      paint.setShader(builder.makeShader());
      if (op == 3)
        canvas->drawRoundRect(rect, p[13], p[13], paint);
      else
        canvas->drawRect(rect, paint);
      break;
    }
    case 5: {
      if (p[2] <= 0 || p[3] <= 0)
        break;
      SkRuntimeShaderBuilder builder(glow_);
      builder.uniform("center") = SkV2{p[0], p[1]};
      builder.uniform("radius") = SkV2{p[2], p[3]};
      builder.uniform("color") = SkV4{p[4], p[5], p[6], p[7]};
      builder.uniform("falloff") = p[8];
      builder.uniform("linearProfile") = p[11];
      builder.uniform("pulse") = static_cast<float>(1 + p[9] * std::sin(time * 2.2 + p[10]));
      paint.setColor(SK_ColorWHITE);
      paint.setShader(builder.makeShader());
      canvas->drawRect(SkRect::MakeXYWH(p[0] - p[2], p[1] - p[3], p[2] * 2, p[3] * 2), paint);
      break;
    }
    case 6: {
      paint.setStyle(SkPaint::kStroke_Style);
      paint.setStrokeCap(SkPaint::kRound_Cap);
      paint.setStrokeWidth(p[8]);
      if (p[9] > 0) {
        const std::array<float, 2> intervals{p[9] * .55f, p[9] * .45f};
        paint.setPathEffect(SkDashPathEffect::Make(intervals, static_cast<float>(-time * p[10])));
      }
      canvas->drawLine(p[0], p[1], p[2], p[3], paint);
      break;
    }
    default:
      throw std::runtime_error("Unsupported drawing command");
    }
  }
}
} // namespace lc
