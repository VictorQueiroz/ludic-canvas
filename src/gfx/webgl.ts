import type { GL } from './gl.ts';

// Feature checks also work for contexts created in another browser realm.
export function isWebGL2(gl: GL): gl is WebGL2RenderingContext {
  return 'texStorage2D' in gl;
}

export function acquireWebGL(canvas: HTMLCanvasElement, renderer?: 'auto' | 'webgl1' | 'webgl2', context?: GL): GL {
  if (renderer !== undefined && renderer !== 'auto' && renderer !== 'webgl1' && renderer !== 'webgl2')
    throw new Error('Unsupported renderer');
  if (context) {
    if (context.canvas !== canvas) throw new Error('The context must belong to the supplied canvas');
    if (renderer && renderer !== 'auto' && (renderer === 'webgl2') !== isWebGL2(context))
      throw new Error('The context must match the requested renderer');
    return context;
  }
  const attributes: WebGLContextAttributes = {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
  };
  if (renderer === 'auto' || renderer === 'webgl2') {
    const gl = canvas.getContext('webgl2', attributes);
    if (gl) return gl;
    if (renderer === 'webgl2') throw new Error('WebGL 2 is unavailable');
  }
  const gl = canvas.getContext('webgl', attributes);
  if (!gl) throw new Error(renderer === 'auto' ? 'WebGL is unavailable' : 'WebGL 1 is unavailable');
  return gl;
}

interface VertexArrays {
  current(): WebGLVertexArrayObjectOES | null;
  create(): WebGLVertexArrayObjectOES | null;
  bind(array: WebGLVertexArrayObjectOES | null): void;
  release(array: WebGLVertexArrayObjectOES): void;
}

/** What the batcher uses beyond plain WebGL 1, as `rendererInfo` lists it. */
export function glFeatures(gl: GL): string[] {
  return [
    ...(isWebGL2(gl) || gl.getExtension('OES_vertex_array_object') ? ['vertex-arrays'] : []),
    ...(isWebGL2(gl) || gl.getExtension('ANGLE_instanced_arrays') ? ['instancing'] : []),
  ];
}

/** The buffer, texture or vertex array at a binding point, or null when nothing is bound. */
export function boundObject(gl: GL, point: number): object | null {
  const bound: unknown = gl.getParameter(point);
  return typeof bound === 'object' ? bound : null;
}

/** Resolve the core or extension dispatch once per batch, including on context restoration. */
export function vertexArrays(gl: GL): VertexArrays | undefined {
  if (isWebGL2(gl))
    return {
      current: () => boundObject(gl, gl.VERTEX_ARRAY_BINDING),
      create: () => gl.createVertexArray(),
      bind: (array) => gl.bindVertexArray(array),
      release: (array) => gl.deleteVertexArray(array),
    };
  const ext = gl.getExtension('OES_vertex_array_object');
  if (ext)
    return {
      current: () => boundObject(gl, ext.VERTEX_ARRAY_BINDING_OES),
      create: () => ext.createVertexArrayOES(),
      bind: (array) => ext.bindVertexArrayOES(array),
      release: (array) => ext.deleteVertexArrayOES(array),
    };
}
