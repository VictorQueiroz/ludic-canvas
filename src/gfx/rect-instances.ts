import { createProgram, fragmentPrecision, type GL, type Program } from './gl.ts';
import { boundObject, isWebGL2, type vertexArrays } from './webgl.ts';

export const roundRectDistance = `
float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}`;

const vertex = `
attribute vec2 a_corner;
attribute vec4 a_box, a_color;
attribute vec3 a_shape;
uniform vec2 u_viewport;
varying vec4 v_color;
varying vec3 v_shape;
varying vec2 v_local;
void main() {
  vec2 pos = mix(a_box.xy, a_box.zw, a_corner);
  vec2 clip = pos / u_viewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_local = (2.0*a_corner - 1.0) * (a_shape.xy + 1.0);
  v_shape = a_shape;
  v_color = a_color;
}`;

const fragment = `
varying vec4 v_color;
varying vec3 v_shape;
varying vec2 v_local;
${roundRectDistance}
void main() {
  float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
  gl_FragColor = v_color * clamp(0.5 - d, 0.0, 1.0);
}`;

// Keep both padded endpoints and the authored half-size: subtracting large
// translated coordinates in the shader would lose precision on thin shapes.
export const rectFloats = 11;

export function rectProgram(gl: GL): Program | null {
  if (!isWebGL2(gl) && !gl.getExtension('ANGLE_instanced_arrays')) return null;
  try {
    return createProgram(gl, vertex, fragmentPrecision(gl) + fragment);
  } catch {
    // Instancing is optional. Keep the existing mixed shader if a driver
    // rejects this specialization and don't retry until context restoration.
    return null;
  }
}

/** The program belongs to the caller. */
export function rectInstances(gl: GL, arrays: NonNullable<ReturnType<typeof vertexArrays>>, program: Program | null) {
  const core = isWebGL2(gl) ? gl : undefined;
  const angle = core ? undefined : gl.getExtension('ANGLE_instanced_arrays');
  if (!program || (!core && !angle)) return null;
  // -1 is GL's own answer for an attribute the program does not have.
  const { a_corner: corner = -1, a_box: box = -1, a_color: color = -1, a_shape: shape = -1 } = program.attrib;
  const vao = arrays.create();
  const corners = gl.createBuffer();
  function dispose() {
    if (vao) arrays.release(vao);
    if (corners) gl.deleteBuffer(corners);
  }
  if (!vao || !corners) {
    dispose();
    return null;
  }
  const previous = arrays.current();
  const buffer = boundObject(gl, gl.ARRAY_BUFFER_BINDING);
  try {
    arrays.bind(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    for (const location of [box, color, shape]) {
      gl.enableVertexAttribArray(location);
      if (core) core.vertexAttribDivisor(location, 1);
      else angle?.vertexAttribDivisorANGLE(location, 1);
    }
  } catch (error) {
    dispose();
    throw error;
  } finally {
    arrays.bind(previous);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  }
  let source: WebGLBuffer | undefined;
  return {
    dispose,
    begin(width: number, height: number) {
      arrays.bind(vao);
      gl.useProgram(program.handle);
      gl.uniform2f(program.uniform.u_viewport ?? null, width, height);
    },
    draw(bound: WebGLBuffer, count: number) {
      if (source !== bound) {
        const stride = rectFloats * 4;
        gl.vertexAttribPointer(box, 4, gl.FLOAT, false, stride, 0);
        gl.vertexAttribPointer(color, 4, gl.FLOAT, false, stride, 16);
        gl.vertexAttribPointer(shape, 3, gl.FLOAT, false, stride, 32);
        source = bound;
      }
      if (core) core.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      else angle?.drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, count);
    },
  };
}
