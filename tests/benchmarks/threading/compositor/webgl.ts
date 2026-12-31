// The compositor's OpenGL ES calls on a WebGL 2 context. Names are small integers, as in GLES.
export type Exports = {
  memory: WebAssembly.Memory;
  _initialize(): void;
  text_buffer(length: number): number;
  initialize(vertexLength: number): number;
  frame_buffer(length: number): number;
  commit(): number;
  animate(
    layer: number,
    property: number,
    from: number,
    target: number,
    response: number,
    damping: number,
    now: number,
  ): void;
  assign(layer: number, property: number, value: number): void;
  scrollable(layer: number, limit: number): void;
  scroll_by(layer: number, delta: number, now: number): void;
  fling(layer: number, velocity: number, now: number): void;
  advance(now: number): number;
  draw(width: number, height: number, atlas: number): void;
  presented(layer: number, property: number): number;
  quads(): number;
  draws(): number;
  skipped(): number;
};

export const properties = ['opacity', 'translateX', 'translateY', 'scaleX', 'scaleY', 'rotation'] as const;

export async function instantiate(
  gl: WebGL2RenderingContext,
  source: Promise<Response>,
  shaders: { vertex: string; fragment: string },
  atlas: ImageBitmap,
) {
  // Index 0 is the null name of every kind.
  const shaderList: (WebGLShader | null)[] = [null];
  const programs: (WebGLProgram | null)[] = [null];
  const buffers: (WebGLBuffer | null)[] = [null];
  const locations: (WebGLUniformLocation | null)[] = [];
  const textures: (WebGLTexture | null)[] = [null, gl.createTexture()];
  let memory: WebAssembly.Memory;
  const words = (at: number, length: number) => new Uint32Array(memory.buffer, at, length);
  const bytes = (at: number, length: number) => new Uint8Array(memory.buffer, at, length);
  const text = (at: number, length = new Uint8Array(memory.buffer).indexOf(0, at) - at) =>
    new TextDecoder().decode(bytes(at, length));
  const add = <Item>(list: Item[], item: Item) => list.push(item) - 1;
  const calls = {
    CreateShader: (type: number) => add(shaderList, gl.createShader(type)),
    ShaderSource(shader: number, _count: number, pointers: number, lengths: number) {
      const [start = 0] = words(pointers, 1);
      const [length = 0] = words(lengths, 1);
      const target = shaderList[shader];
      if (target) gl.shaderSource(target, text(start, length));
    },
    CompileShader(shader: number) {
      const target = shaderList[shader];
      if (target) gl.compileShader(target);
    },
    CreateProgram: () => add(programs, gl.createProgram()),
    AttachShader(program: number, shader: number) {
      const [to, from] = [programs[program], shaderList[shader]];
      if (to && from) gl.attachShader(to, from);
    },
    BindAttribLocation(program: number, index: number, name: number) {
      const target = programs[program];
      if (target) gl.bindAttribLocation(target, index, text(name));
    },
    LinkProgram(program: number) {
      const target = programs[program];
      if (target) gl.linkProgram(target);
    },
    GetProgramiv(program: number, name: number, value: number) {
      const target = programs[program];
      words(value, 1)[0] = target && gl.getProgramParameter(target, name) ? 1 : 0;
    },
    UseProgram: (program: number) => gl.useProgram(programs[program] ?? null),
    GetUniformLocation(program: number, name: number) {
      const target = programs[program];
      return add(locations, target ? gl.getUniformLocation(target, text(name)) : null);
    },
    Uniform1i: (location: number, value: number) => gl.uniform1i(locations[location] ?? null, value),
    Uniform1f: (location: number, value: number) => gl.uniform1f(locations[location] ?? null, value),
    Uniform2f: (location: number, x: number, y: number) => gl.uniform2f(locations[location] ?? null, x, y),
    GenBuffers(count: number, names: number) {
      for (let index = 0; index < count; index++) words(names, count)[index] = add(buffers, gl.createBuffer());
    },
    BindBuffer: (target: number, buffer: number) => gl.bindBuffer(target, buffers[buffer] ?? null),
    BufferData: (target: number, size: number, data: number, usage: number) =>
      gl.bufferData(target, bytes(data, size), usage),
    EnableVertexAttribArray: (index: number) => gl.enableVertexAttribArray(index),
    VertexAttribPointer: (
      index: number,
      size: number,
      type: number,
      normalized: number,
      stride: number,
      offset: number,
    ) => gl.vertexAttribPointer(index, size, type, normalized !== 0, stride, offset),
    ActiveTexture: (unit: number) => gl.activeTexture(unit),
    BindTexture: (target: number, texture: number) => gl.bindTexture(target, textures[texture] ?? null),
    Viewport: (x: number, y: number, w: number, h: number) => gl.viewport(x, y, w, h),
    Scissor: (x: number, y: number, w: number, h: number) => gl.scissor(x, y, w, h),
    Enable: (capability: number) => gl.enable(capability),
    Disable: (capability: number) => gl.disable(capability),
    BlendFunc: (from: number, to: number) => gl.blendFunc(from, to),
    ClearColor: (r: number, g: number, b: number, a: number) => gl.clearColor(r, g, b, a),
    Clear: (mask: number) => gl.clear(mask),
    DrawElements: (mode: number, count: number, type: number, offset: number) =>
      gl.drawElements(mode, count, type, offset),
  };
  const { instance } = await WebAssembly.instantiateStreaming(source, { gl: calls });
  const exports = instance.exports as Exports;
  memory = exports.memory;
  exports._initialize();

  gl.bindTexture(gl.TEXTURE_2D, textures[1] ?? null);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
  for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);

  const encoded = new TextEncoder().encode(shaders.vertex + shaders.fragment);
  const at = exports.text_buffer(encoded.length);
  bytes(at, encoded.length).set(encoded);
  if (!exports.initialize(new TextEncoder().encode(shaders.vertex).length)) throw new Error('Shaders did not link');
  return {
    exports,
    commit(commands: Float32Array) {
      const start = exports.frame_buffer(commands.length);
      new Float32Array(exports.memory.buffer, start, commands.length).set(commands);
      if (!exports.commit()) throw new Error('Frame refused');
    },
  };
}
