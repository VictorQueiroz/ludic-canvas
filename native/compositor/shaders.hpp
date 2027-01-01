// Generated from src/gfx/batch.ts by tools/compositor/shaders.ts. Do not edit.
#pragma once

#include <string_view>

namespace lc::compositor::shaders {
constexpr std::string_view vertex = R"glsl(attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_color;
attribute vec4 a_params;
attribute vec4 a_shape;
attribute vec2 a_local;
uniform vec2 u_viewport;
varying vec2 v_uv;
varying vec4 v_color;
varying vec4 v_params;
varying vec4 v_shape;
varying vec2 v_local;
void main() {
  vec2 clip = a_pos / u_viewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_uv; v_color = a_color; v_params = a_params; v_shape = a_shape; v_local = a_local;
}
)glsl";

constexpr std::string_view fragment = R"glsl(precision highp float;
uniform sampler2D u_image;
uniform sampler2D u_font0;
uniform sampler2D u_font1;
uniform sampler2D u_font2;
uniform sampler2D u_font3;
uniform float u_time;
uniform vec4 u_light;
varying vec2 v_uv;
varying vec4 v_color;
varying vec4 v_params;
varying vec4 v_shape;
varying vec2 v_local;


float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
// Mirror into the nearest corner. The low byte selects arcs; the next
// nibble omits straight borders. Keep them split for mediump WebGL 1.
float surfaceCoverage() {
  bool right = v_local.x > 0.0;
  bool bottom = v_local.y > 0.0;
  vec2 radii = bottom ? v_shape.zw : v_shape.xy;
  float r = right ? radii.y : radii.x;
  float divisor = (bottom ? 16.0 : 1.0) * (right ? 4.0 : 1.0);
  float kind = mod(floor((v_params.y + 0.5) / divisor), 4.0);
  float edges = v_params.z + 0.5;
  bool xBorder = mod(floor(edges / (right ? 2.0 : 8.0)), 2.0) < 1.0;
  bool yBorder = mod(floor(edges / (bottom ? 4.0 : 1.0)), 2.0) < 1.0;
  float stroke = v_params.w;
  vec2 p = v_uv - abs(v_local);
  float inside = min(p.x,p.y);
  if (kind >= 2.0 && r > 0.0) {
    if (kind == 3.0) {
      p = p.yx;
      bool swapBorder = xBorder;
      xBorder = yBorder;
      yBorder = swapBorder;
    }
    float arc = length(max(vec2(p.x+r,r-p.y),vec2(0.0))) - r;
    inside = min(arc,p.x+r);
    if (stroke <= 0.0 || yBorder) inside = min(inside,p.y);
    // Either adjoining stroke owns the arc, but not the omitted straight edge.
    if (p.y < r) p.y = min(p.y,arc);
    p.x = arc;
  } else if (r > 0.0 && max(p.x,p.y) < r) {
    inside = kind == 0.0 ? r - length(vec2(r)-p) : min(inside,length(p)-r);
    p = vec2(inside);
  }
  float coverage = clamp(0.5 + inside,0.0,1.0);
  if (stroke < 0.0) return coverage * smoothstep(0.0,-stroke,inside);
  if (stroke == 0.0) return coverage;
  if (!xBorder && !yBorder) return 0.0;
  float inset = xBorder && yBorder ? min(p.x,p.y) : xBorder ? p.x : p.y;
  return coverage * clamp(0.5 + stroke - inset,0.0,1.0);
}
float median(float r, float g, float b) { return max(min(r, g), min(max(r, g), b)); }

void main() {
  float mode = v_params.x;
  if (mode < 0.5) {                       // filled rounded rect
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    gl_FragColor = v_color * clamp(0.5 - d, 0.0, 1.0);
  } else if (mode < 1.5) {                // border ring
    if (v_params.w > 0.0) {
      // Reflect about the arc bisector. Beyond the endpoint, use the
      // round cap's distance instead of the circle's radial distance.
      vec2 q = vec2(dot(v_local,v_shape.xy), abs(dot(v_local,vec2(-v_shape.y,v_shape.x))));
      float dist = q.y*v_shape.z > q.x*v_shape.w
        ? length(q-v_params.y*v_shape.zw) : abs(length(q)-v_params.y);
      // One device pixel can contain both edges of a thin stroke.
      gl_FragColor = v_color * min(2.0 * v_params.z,clamp(0.5 + v_params.z - dist,0.0,1.0));
      return;
    }
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    float a = min(v_shape.w,clamp(min(0.5 - d,0.5 + d + v_shape.w),0.0,1.0));
    gl_FragColor = v_color * a;
  } else if (mode < 2.5) {                // image, rounded clip, desaturate
    vec4 t = texture2D(u_image, v_uv);
    float l = dot(t.rgb, vec3(0.299, 0.587, 0.114));
    t.rgb = mix(t.rgb, vec3(l), v_params.y);
    t.rgb *= 1.0 - v_params.z;            // darken
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    gl_FragColor = t * v_color * clamp(0.5 - d, 0.0, 1.0);
  } else if (mode < 3.5) {                // MSDF glyph
    float f = v_params.y;
    vec4 s;
    if (f < 0.5) s = texture2D(u_font0, v_uv);
    else if (f < 1.5) s = texture2D(u_font1, v_uv);
    else if (f < 2.5) s = texture2D(u_font2, v_uv);
    else s = texture2D(u_font3, v_uv);
    float sd = median(s.r, s.g, s.b) - 0.5 + v_params.w;   // w: weight (embolden)
    float a = clamp(sd * v_params.z + 0.5, 0.0, 1.0);       // z: screen px range
    gl_FragColor = v_color * a;
  } else if (mode < 4.5) {                // soft glow ellipse
    vec2 q = v_local / v_shape.xy;
    float r2 = dot(q, q);
    float a = v_params.z > 0.5 ? max(0.0, 1.0 - sqrt(r2)) : exp(-r2 * v_shape.z) * (1.0 - smoothstep(0.7, 1.0, sqrt(r2)));
    float pulse = 1.0 + v_shape.w * sin(u_time * 2.2 + v_params.y);
    gl_FragColor = v_color * a * pulse;
  } else if (mode < 5.5) {                // capsule line, optional marching dashes
    float hx = v_shape.x;
    float d = length(vec2(max(abs(v_local.x) - hx, 0.0), v_local.y)) - v_shape.y;
    float a = clamp(0.5 - d, 0.0, 1.0);
    if (v_shape.z > 0.0) {
      float t = mod(v_local.x + hx - u_time * v_params.y, v_shape.z);
      a *= smoothstep(0.0, 1.0, t) * (1.0 - smoothstep(v_shape.z * 0.55 - 1.0, v_shape.z * 0.55, t));
    }
    gl_FragColor = v_color * a;
  } else if (mode < 6.5) {                // vertical gradient, rounded
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    float t = clamp(v_local.y / (2.0 * v_shape.y) + 0.5, 0.0, 1.0);
    vec4 c = mix(v_color, vec4(v_params.yzw, 1.0) * v_shape.w, t);
    gl_FragColor = c * clamp(0.5 - d, 0.0, 1.0);
  } else {
    float coverage = surfaceCoverage();
    if (mode > 8.5) {
      vec4 sum = vec4(0.0);
      float total = 0.0;
      for (int y = -3; y <= 3; y++) {
        for (int x = -3; x <= 3; x++) {
          vec2 q = vec2(float(x),float(y)) * (2.0/3.0);
          float weight = exp(-0.5 * dot(q,q));
          sum += texture2D(u_image,(gl_FragCoord.xy + q * u_light.zw) / u_light.xy) * weight;
          total += weight;
        }
      }
      gl_FragColor = sum * (v_color.a * coverage / total);
      return;
    }
    if (mode > 7.5) {
      vec2 offset = (v_local + v_uv - u_light.xy) / u_light.z;
      coverage *= mix(exp(-0.5 * dot(offset,offset)),1.0,u_light.w);
    }
    gl_FragColor = v_color * coverage;
  }
}
)glsl";
} // namespace lc::compositor::shaders
