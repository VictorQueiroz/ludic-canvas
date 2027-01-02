// The OpenGL ES functions of native/compositor/gl.hpp on a WebGL 2 context. WebAssembly knows a WebGL object
// by a number, as OpenGL does.
class Names<Item> {
  readonly #items = new Map<number, Item>();
  #last = 0;
  get size() {
    return this.#items.size;
  }
  /** Zero is the null name of every kind. */
  add(item: Item | null) {
    if (item === null) return 0;
    this.#items.set(++this.#last, item);
    return this.#last;
  }
  get = (name: number): Item | null => this.#items.get(name) ?? null;
  take(name: number) {
    const item = this.get(name);
    this.#items.delete(name);
    return item;
  }
  /** Removes and returns everything. */
  drain() {
    const items = [...this.#items.values()];
    this.#items.clear();
    return items;
  }
}

export function webgl(gl: WebGL2RenderingContext, memory: () => WebAssembly.Memory) {
  const shaders = new Names<WebGLShader>();
  const programs = new Names<WebGLProgram>();
  const locations = new Names<WebGLUniformLocation>();
  const buffers = new Names<WebGLBuffer>();
  const textures = new Names<WebGLTexture>();
  const framebuffers = new Names<WebGLFramebuffer>();
  const bytes = (at: number, length?: number) => new Uint8Array(memory().buffer, at, length);
  const words = (at: number, length: number) => new Int32Array(memory().buffer, at, length);
  const text = (at: number, length = bytes(at).indexOf(0)) => new TextDecoder().decode(bytes(at, length));
  const generate =
    <Item>(names: Names<Item>, create: () => Item | null) =>
    (count: number, at: number) => {
      for (let index = 0; index < count; index++) words(at, count)[index] = names.add(create());
    };
  const remove =
    <Item>(names: Names<Item>, drop: (item: Item | null) => void) =>
    (count: number, at: number) =>
      words(at, count).forEach((name) => drop(names.take(name)));
  const withProgram = <Result>(name: number, use: (program: WebGLProgram) => Result) => {
    const program = programs.get(name);
    if (!program) throw new Error('Unknown program');
    return use(program);
  };
  const withShader = (name: number, use: (shader: WebGLShader) => void) => {
    const shader = shaders.get(name);
    if (!shader) throw new Error('Unknown shader');
    use(shader);
  };
  const calls: Record<string, (...values: number[]) => number | void> = {
    CreateShader: (type = 0) => shaders.add(gl.createShader(type)),
    ShaderSource: (shader = 0, count = 0, sources = 0, lengths = 0) =>
      withShader(shader, (target) =>
        gl.shaderSource(
          target,
          [...words(sources, count)].map((at, index) => text(at, words(lengths, count)[index])).join(''),
        ),
      ),
    CompileShader: (shader = 0) => withShader(shader, (target) => gl.compileShader(target)),
    DeleteShader: (shader = 0) => gl.deleteShader(shaders.take(shader)),
    CreateProgram: () => programs.add(gl.createProgram()),
    AttachShader: (program = 0, shader = 0) =>
      withProgram(program, (target) => withShader(shader, (source) => gl.attachShader(target, source))),
    BindAttribLocation: (program = 0, index = 0, name = 0) =>
      withProgram(program, (target) => gl.bindAttribLocation(target, index, text(name))),
    LinkProgram: (program = 0) => withProgram(program, (target) => gl.linkProgram(target)),
    GetProgramiv: (program = 0, name = 0, at = 0) => {
      words(at, 1)[0] = Number(withProgram(program, (target): unknown => gl.getProgramParameter(target, name)));
    },
    UseProgram: (program = 0) => gl.useProgram(programs.get(program)),
    DeleteProgram: (program = 0) => gl.deleteProgram(programs.take(program)),
    GetUniformLocation: (program = 0, name = 0) =>
      withProgram(program, (target) => locations.add(gl.getUniformLocation(target, text(name))) || -1),
    Uniform1i: (location = 0, value = 0) => gl.uniform1i(locations.get(location), value),
    Uniform1f: (location = 0, value = 0) => gl.uniform1f(locations.get(location), value),
    Uniform2f: (location = 0, x = 0, y = 0) => gl.uniform2f(locations.get(location), x, y),
    Uniform4f: (location = 0, x = 0, y = 0, z = 0, w = 0) => gl.uniform4f(locations.get(location), x, y, z, w),
    GenBuffers: generate(buffers, () => gl.createBuffer()),
    BindBuffer: (target = 0, buffer = 0) => gl.bindBuffer(target, buffers.get(buffer)),
    BufferData: (target = 0, size = 0, data = 0, usage = 0) => gl.bufferData(target, bytes(data, size), usage),
    DeleteBuffers: remove(buffers, (buffer) => gl.deleteBuffer(buffer)),
    EnableVertexAttribArray: (index = 0) => gl.enableVertexAttribArray(index),
    VertexAttribPointer: (index = 0, size = 0, type = 0, normalized = 0, stride = 0, offset = 0) =>
      gl.vertexAttribPointer(index, size, type, normalized !== 0, stride, offset),
    GetIntegerv: (name = 0, at = 0) => {
      words(at, 1)[0] = Number(gl.getParameter(name));
    },
    GenTextures: generate(textures, () => gl.createTexture()),
    ActiveTexture: (unit = 0) => gl.activeTexture(unit),
    BindTexture: (target = 0, texture = 0) => gl.bindTexture(target, textures.get(texture)),
    TexImage2D: (
      target = 0,
      level = 0,
      internal = 0,
      width = 0,
      height = 0,
      border = 0,
      format = 0,
      type = 0,
      at = 0,
    ) =>
      gl.texImage2D(
        target,
        level,
        internal,
        width,
        height,
        border,
        format,
        type,
        at ? bytes(at, width * height * 4) : null,
      ),
    // For text that a platform shapes, which a browser never sends.
    TexSubImage2D: (target = 0, level = 0, x = 0, y = 0, width = 0, height = 0, format = 0, type = 0, at = 0) =>
      gl.texSubImage2D(target, level, x, y, width, height, format, type, bytes(at, width * height * 4)),
    CopyTexSubImage2D: (target = 0, level = 0, x = 0, y = 0, left = 0, bottom = 0, width = 0, height = 0) =>
      gl.copyTexSubImage2D(target, level, x, y, left, bottom, width, height),
    TexParameteri: (target = 0, name = 0, value = 0) => gl.texParameteri(target, name, value),
    DeleteTextures: remove(textures, (texture) => gl.deleteTexture(texture)),
    GenFramebuffers: generate(framebuffers, () => gl.createFramebuffer()),
    BindFramebuffer: (target = 0, framebuffer = 0) => gl.bindFramebuffer(target, framebuffers.get(framebuffer)),
    FramebufferTexture2D: (target = 0, attachment = 0, kind = 0, texture = 0, level = 0) =>
      gl.framebufferTexture2D(target, attachment, kind, textures.get(texture), level),
    CheckFramebufferStatus: (target = 0) => gl.checkFramebufferStatus(target),
    DeleteFramebuffers: remove(framebuffers, (framebuffer) => gl.deleteFramebuffer(framebuffer)),
    Viewport: (x = 0, y = 0, width = 0, height = 0) => gl.viewport(x, y, width, height),
    Scissor: (x = 0, y = 0, width = 0, height = 0) => gl.scissor(x, y, width, height),
    Enable: (capability = 0) => gl.enable(capability),
    Disable: (capability = 0) => gl.disable(capability),
    BlendFunc: (source = 0, destination = 0) => gl.blendFunc(source, destination),
    ClearColor: (r = 0, g = 0, b = 0, a = 0) => gl.clearColor(r, g, b, a),
    Clear: (mask = 0) => gl.clear(mask),
    DrawElements: (mode = 0, count = 0, type = 0, offset = 0) => gl.drawElements(mode, count, type, offset),
  };
  return {
    calls,
    /** Names a texture that JavaScript made. The module then owns it. */
    adopt: (texture: WebGLTexture) => textures.add(texture),
    /** Frees a named texture that the module did not take. */
    abandon: (name: number) => gl.deleteTexture(textures.take(name)),
    /** Frees the textures that the module ignored because it had failed. Call it once the module has closed. */
    close: () => {
      for (const texture of textures.drain()) gl.deleteTexture(texture);
    },
    /** Objects that exist, besides uniform locations, which a program frees. */
    live: () => shaders.size + programs.size + buffers.size + textures.size + framebuffers.size,
  };
}
