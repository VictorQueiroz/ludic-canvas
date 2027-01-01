// Thin WebGL helpers: programs, textures, framebuffers. No abstractions
// beyond what the renderers actually share.

import { present } from '../present.ts';
import { boundObject, isWebGL2 } from './webgl.ts';

export type GL = WebGLRenderingContext;

export interface Program {
  handle: WebGLProgram;
  attrib: Record<string, number>;
  uniform: Record<string, WebGLUniformLocation | null>;
}

export function createProgram(gl: GL, vertex: string, fragment: string): Program {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Unable to allocate a WebGL shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile failed: ${log}\n${source}`);
    }
    return shader;
  };
  let handle: WebGLProgram | null = null;
  let vs: WebGLShader | undefined, fs: WebGLShader | undefined;
  try {
    vs = compile(gl.VERTEX_SHADER, vertex);
    fs = compile(gl.FRAGMENT_SHADER, fragment);
    handle = gl.createProgram();
    if (!handle) throw new Error('Unable to allocate a WebGL program');
    gl.attachShader(handle, vs);
    gl.attachShader(handle, fs);
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS))
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(handle)}`);
    const attrib: Record<string, number> = {};
    for (let i = 0; i < gl.getProgramParameter(handle, gl.ACTIVE_ATTRIBUTES); i++) {
      const info = present(gl.getActiveAttrib(handle, i), 'active attribute');
      attrib[info.name] = gl.getAttribLocation(handle, info.name);
    }
    const uniform: Record<string, WebGLUniformLocation | null> = {};
    for (let i = 0; i < gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS); i++) {
      const info = present(gl.getActiveUniform(handle, i), 'active uniform');
      const name = info.name.replace(/\[0\]$/, '');
      uniform[name] = gl.getUniformLocation(handle, name);
    }
    return { handle, attrib, uniform };
  } catch (error) {
    if (handle) gl.deleteProgram(handle);
    throw error;
  } finally {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
  }
}

/** Fragment precision: highp where available (UI SDFs work in device pixels). */
export function fragmentPrecision(gl: GL): string {
  const high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
  return high && high.precision > 0 ? 'precision highp float;' : 'precision mediump float;';
}

export interface Texture {
  handle: WebGLTexture;
  width: number;
  height: number;
  logicalWidth?: number;
  logicalHeight?: number;
  bytes: number;
}

export function createTexture(
  gl: GL,
  source: TexImageSource | { width: number; height: number; data: Uint8Array | null },
  options: { premultiply?: boolean; linear?: boolean; maxSize?: number; into?: WebGLTexture } = {},
): Texture {
  const size = 'displayWidth' in source ? { width: source.displayWidth, height: source.displayHeight } : source;
  const width = Number(
    'videoWidth' in size ? size.videoWidth : 'naturalWidth' in size ? size.naturalWidth : size.width,
  );
  const height = Number(
    'videoHeight' in size ? size.videoHeight : 'naturalHeight' in size ? size.naturalHeight : size.height,
  );
  const limit = Math.min(options.maxSize ?? 8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > limit ||
    height > limit
  )
    throw new Error(`Texture dimensions ${width} x ${height} exceed the supported limit ${limit}`);
  // `into` re-uploads an existing texture in place (live images); otherwise allocate one.
  const handle = options.into ?? gl.createTexture();
  if (!handle) throw new Error('Unable to allocate a WebGL texture');
  // Decodes resolve between frames. Restore upload state so an engine's cached
  // bindings, alignment and Y orientation remain valid until the UI draw pass.
  const binding = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const parameters: number[] = [
    gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,
    gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
    gl.UNPACK_FLIP_Y_WEBGL,
    gl.UNPACK_ALIGNMENT,
  ];
  const gl2 = isWebGL2(gl) ? gl : undefined;
  const unpackBuffer = gl2 && boundObject(gl2, gl2.PIXEL_UNPACK_BUFFER_BINDING);
  const offset = parameters.length;
  if (gl2)
    parameters.push(
      gl2.UNPACK_ROW_LENGTH,
      gl2.UNPACK_SKIP_PIXELS,
      gl2.UNPACK_SKIP_ROWS,
      gl2.UNPACK_IMAGE_HEIGHT,
      gl2.UNPACK_SKIP_IMAGES,
    );
  const saved = parameters.map((parameter) => ({ parameter, value: gl.getParameter(parameter) as number }));
  try {
    if (gl2 && unpackBuffer) gl2.bindBuffer(gl2.PIXEL_UNPACK_BUFFER, null);
    for (const { parameter } of saved.slice(offset)) gl.pixelStorei(parameter, 0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, options.premultiply ?? true);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if ('data' in source) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }
    const filter = options.linear === false ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return { handle, width, height, bytes: width * height * 4 };
  } catch (error) {
    if (!options.into) gl.deleteTexture(handle);
    throw error;
  } finally {
    for (const { parameter, value } of saved) gl.pixelStorei(parameter, value);
    gl.bindTexture(gl.TEXTURE_2D, binding);
    if (gl2 && unpackBuffer) gl2.bindBuffer(gl2.PIXEL_UNPACK_BUFFER, unpackBuffer);
  }
}

export interface Framebuffer {
  fbo: WebGLFramebuffer;
  texture: Texture;
}

export function createFramebuffer(gl: GL, width: number, height: number): Framebuffer {
  const texture = createTexture(gl, { width, height, data: null }, { premultiply: false });
  let fbo: WebGLFramebuffer | undefined;
  try {
    fbo = present(gl.createFramebuffer(), 'framebuffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture.handle, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, texture };
  } catch (error) {
    if (fbo) gl.deleteFramebuffer(fbo);
    gl.deleteTexture(texture.handle);
    throw error;
  }
}

export function deleteFramebuffer(gl: GL, fb: Framebuffer | undefined) {
  if (!fb) return;
  gl.deleteFramebuffer(fb.fbo);
  gl.deleteTexture(fb.texture.handle);
}

/** A unit quad (two triangles) in [0,1]², shared by full-screen passes. */
export function createQuad(gl: GL): WebGLBuffer {
  const buffer = present(gl.createBuffer(), 'quad buffer');
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
  return buffer;
}

/** Parses "#rrggbb", "#rrggbbaa" or "rgba(r,g,b,a)" into premultiplied [r,g,b,a] 0..1. */
export { parseColor } from '../platform/color.ts';
