/** One instance per quad; only color interpolation can use reduced precision. */
export function shader(half: boolean) {
  const color = half ? 'vec4h' : 'vec4f';
  return `${half ? 'enable f16;' : ''}
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: ${color},
  @location(2) @interpolate(flat) params: vec4f,
  @location(3) @interpolate(flat) shape: vec4f,
  @location(4) local: vec2f,
  @location(5) @interpolate(flat) extra: vec4f,
}
@group(0) @binding(0) var<uniform> frame: vec4f;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var image: texture_2d<f32>;
@group(0) @binding(3) var font0: texture_2d<f32>;
@group(0) @binding(4) var font1: texture_2d<f32>;
@group(0) @binding(5) var font2: texture_2d<f32>;
@group(0) @binding(6) var font3: texture_2d<f32>;

@vertex fn vertex(
  @builtin(vertex_index) i: u32,
  @location(0) bounds: vec4f,
  @location(1) uv: vec4f,
  @location(2) color: vec4f,
  @location(3) params: vec4f,
  @location(4) shape: vec4f
) -> Vertex {
  let corner = vec2f(f32(i & 1u), f32(i >> 1u));
  let side = corner * 2.0 - 1.0;
  let mode = params.x;
  let pad = select(1.0, 0.0, mode == 2.0 || mode == 3.0);
  var local = side * (bounds.zw * 0.5 + pad);
  var pos = bounds.xy + bounds.zw * 0.5 + local;
  var tex = mix(uv.xy,uv.zw,corner);
  if (mode >= 4096.0) {
    local += side * params.zw;
    pos = bounds.xy + bounds.zw * 0.5 + local;
    tex = bounds.zw * 0.5;
  } else if (mode == 5.0) {
    // For capsules bounds.xy carries the center and .zw the unit direction.
    local = side * vec2f(shape.x + shape.y + 1.0, shape.y + 1.0);
    pos = bounds.xy + local.x * bounds.zw + local.y * vec2f(-bounds.w, bounds.z);
  }
  let clip = pos / frame.xy * 2.0 - 1.0;
  return Vertex(vec4f(clip.x,-clip.y,0.0,1.0),tex,${color}(color),params,shape,local,uv);
}

fn distanceToBox(p: vec2f, shape: vec4f) -> f32 {
  let q = abs(p) - shape.xy + shape.z;
  return length(max(q,vec2f(0.0))) + min(max(q.x,q.y),0.0) - shape.z;
}

// Keep this signed-distance test in sync with the WebGL surface path.
fn surfaceCoverage(v: Vertex) -> f32 {
  let flags = u32(v.params.x);
  let right = v.local.x > 0.0;
  let bottom = v.local.y > 0.0;
  let index = select(0u,1u,right) + select(0u,2u,bottom);
  let kind = (flags >> (2u * index)) & 3u;
  let r = v.shape[index];
  var closed = vec2<bool>((flags & select(2048u,512u,right)) == 0u,
                          (flags & select(256u,1024u,bottom)) == 0u);
  let stroke = v.params.y;
  var p = v.uv - abs(v.local);
  var inside = min(p.x,p.y);
  if (kind >= 2u && r > 0.0) {
    if (kind == 3u) {
      p = p.yx;
      closed = closed.yx;
    }
    let arc = length(max(vec2f(p.x+r,r-p.y),vec2f(0.0))) - r;
    inside = min(arc,p.x+r);
    if (stroke <= 0.0 || closed.y) { inside = min(inside,p.y); }
    if (p.y < r) { p.y = min(p.y,arc); }
    p.x = arc;
  } else if (r > 0.0 && max(p.x,p.y) < r) {
    inside = select(min(inside,length(p)-r),r-length(vec2f(r)-p),kind == 0u);
    p = vec2f(inside);
  }
  let coverage = saturate(0.5+inside);
  if (stroke < 0.0) { return coverage * smoothstep(0.0,-stroke,inside); }
  if (stroke == 0.0) { return coverage; }
  if (!any(closed)) { return 0.0; }
  let inset = select(select(p.y,p.x,closed.x),min(p.x,p.y),all(closed));
  return coverage * saturate(0.5+stroke-inset);
}

@fragment fn fragment(v: Vertex) -> @location(0) vec4f {
  let p = v.params;
  let s = v.shape;
  let c = vec4f(v.color);
  if (p.x >= 16384.0) {
    var sum = vec4f(0.0);
    var total = 0.0;
    for (var y = -3; y <= 3; y++) {
      for (var x = -3; x <= 3; x++) {
        let q = vec2f(f32(x),f32(y)) * (2.0/3.0);
        let weight = exp(-0.5 * dot(q,q));
        let uv = (v.position.xy + q * v.extra.zw) / v.extra.xy;
        sum += textureSampleLevel(image,linearSampler,uv,0) * weight;
        total += weight;
      }
    }
    return sum * (c.a * surfaceCoverage(v) / total);
  }
  if (p.x >= 8192.0) {
    let offset = (v.local + v.uv - v.extra.xy) / v.extra.z;
    let strength = mix(exp(-0.5 * dot(offset,offset)),1.0,v.extra.w);
    return c * (strength * surfaceCoverage(v));
  }
  if (p.x >= 4096.0) {
    let t = saturate(v.local.y / (2.0 * v.uv.y) + 0.5);
    return mix(c, v.extra, t) * surfaceCoverage(v);
  }
  switch u32(p.x) {
    case 0u: { return c * saturate(0.5 - distanceToBox(v.local,s)); }
    case 1u: {
      if (p.w > 0.0) {
        let q = vec2f(dot(v.local,s.xy),abs(dot(v.local,vec2f(-s.y,s.x))));
        let dist = select(abs(length(q)-p.y),length(q-p.y*s.zw),q.y*s.z > q.x*s.w);
        return c * min(2.0*p.z,saturate(0.5 + p.z - dist));
      }
      let d = distanceToBox(v.local,s);
      return c * min(s.w,saturate(min(0.5-d,0.5+d+s.w)));
    }
    case 2u: {
      let t = textureSampleLevel(image,linearSampler,v.uv,0);
      let l = dot(t.rgb,vec3f(0.299,0.587,0.114));
      let rgb = mix(t.rgb,vec3f(l),p.y) * (1.0-p.z);
      return vec4f(rgb,t.a) * c * saturate(0.5-distanceToBox(v.local,s));
    }
    case 3u: {
      var t: vec4f;
      switch u32(p.y) {
        case 0u: { t = textureSampleLevel(font0,linearSampler,v.uv,0); }
        case 1u: { t = textureSampleLevel(font1,linearSampler,v.uv,0); }
        case 2u: { t = textureSampleLevel(font2,linearSampler,v.uv,0); }
        default: { t = textureSampleLevel(font3,linearSampler,v.uv,0); }
      }
      let median = max(min(t.r,t.g),min(max(t.r,t.g),t.b));
      return c * saturate((median - 0.5 + p.w) * p.z + 0.5);
    }
    case 4u: {
      let q = v.local / s.xy;
      let r2 = dot(q,q);
      let pulse = 1.0 + s.w * sin(frame.z * 2.2 + p.y);
      if (p.z > 0.5) { return c * max(0.0, 1.0 - sqrt(r2)) * pulse; }
      return c * exp(-r2*s.z) * (1.0 - smoothstep(0.7,1.0,sqrt(r2))) * pulse;
    }
    case 5u: {
      let d = length(vec2f(max(abs(v.local.x)-s.x,0.0),v.local.y)) - s.y;
      var a = saturate(0.5-d);
      if (s.z > 0.0) {
        let x = v.local.x + s.x - frame.z*p.y;
        let t = x - s.z * floor(x/s.z);
        a *= smoothstep(0.0,1.0,t) * (1.0-smoothstep(s.z*0.55-1.0,s.z*0.55,t));
      }
      return c * a;
    }
    default: {
      let t = saturate(v.local.y / (2.0*s.y) + 0.5);
      return mix(c,vec4f(p.yzw,1.0)*s.w,t) * saturate(0.5-distanceToBox(v.local,s));
    }
  }
}`;
}
