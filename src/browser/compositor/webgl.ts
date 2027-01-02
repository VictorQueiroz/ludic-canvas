import { present } from '../../present.ts';
import type { compositorImports, ImportsOf } from '../../wasm/imports.ts';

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
  /** For calls that cannot take the null name. */
  need = (name: number) => present(this.get(name), 'WebGL object');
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
  const calls: ImportsOf<typeof compositorImports>['gl'] = {
    CreateShader: (type) => shaders.add(gl.createShader(type)),
    ShaderSource: (shader, count, sources, lengths) =>
      gl.shaderSource(
        shaders.need(shader),
        [...words(sources, count)].map((at, index) => text(at, words(lengths, count)[index])).join(''),
      ),
    CompileShader: (shader) => gl.compileShader(shaders.need(shader)),
    DeleteShader: (shader) => gl.deleteShader(shaders.take(shader)),
    CreateProgram: () => programs.add(gl.createProgram()),
    AttachShader: (program, shader) => gl.attachShader(programs.need(program), shaders.need(shader)),
    BindAttribLocation: (program, index, name) => gl.bindAttribLocation(programs.need(program), index, text(name)),
    LinkProgram: (program) => gl.linkProgram(programs.need(program)),
    GetProgramiv: (program, name, at) => {
      words(at, 1)[0] = Number(gl.getProgramParameter(programs.need(program), name));
    },
    UseProgram: (program) => gl.useProgram(programs.get(program)),
    DeleteProgram: (program) => gl.deleteProgram(programs.take(program)),
    GetUniformLocation: (program, name) =>
      locations.add(gl.getUniformLocation(programs.need(program), text(name))) || -1,
    Uniform1i: (location, value) => gl.uniform1i(locations.get(location), value),
    Uniform1f: (location, value) => gl.uniform1f(locations.get(location), value),
    Uniform2f: (location, x, y) => gl.uniform2f(locations.get(location), x, y),
    Uniform4f: (location, x, y, z, w) => gl.uniform4f(locations.get(location), x, y, z, w),
    GenBuffers: generate(buffers, () => gl.createBuffer()),
    BindBuffer: (target, buffer) => gl.bindBuffer(target, buffers.get(buffer)),
    BufferData: (target, size, data, usage) => gl.bufferData(target, bytes(data, size), usage),
    DeleteBuffers: remove(buffers, (buffer) => gl.deleteBuffer(buffer)),
    EnableVertexAttribArray: (index) => gl.enableVertexAttribArray(index),
    VertexAttribPointer: (index, size, type, normalized, stride, offset) =>
      gl.vertexAttribPointer(index, size, type, normalized !== 0, stride, offset),
    GetIntegerv: (name, at) => {
      words(at, 1)[0] = Number(gl.getParameter(name));
    },
    GenTextures: generate(textures, () => gl.createTexture()),
    ActiveTexture: (unit) => gl.activeTexture(unit),
    BindTexture: (target, texture) => gl.bindTexture(target, textures.get(texture)),
    TexImage2D: (target, level, internal, width, height, border, format, type, at) =>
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
    TexSubImage2D: (target, level, x, y, width, height, format, type, at) =>
      gl.texSubImage2D(target, level, x, y, width, height, format, type, bytes(at, width * height * 4)),
    CopyTexSubImage2D: (target, level, x, y, left, bottom, width, height) =>
      gl.copyTexSubImage2D(target, level, x, y, left, bottom, width, height),
    TexParameteri: (target, name, value) => gl.texParameteri(target, name, value),
    DeleteTextures: remove(textures, (texture) => gl.deleteTexture(texture)),
    GenFramebuffers: generate(framebuffers, () => gl.createFramebuffer()),
    BindFramebuffer: (target, framebuffer) => gl.bindFramebuffer(target, framebuffers.get(framebuffer)),
    FramebufferTexture2D: (target, attachment, kind, texture, level) =>
      gl.framebufferTexture2D(target, attachment, kind, textures.get(texture), level),
    CheckFramebufferStatus: (target) => gl.checkFramebufferStatus(target),
    DeleteFramebuffers: remove(framebuffers, (framebuffer) => gl.deleteFramebuffer(framebuffer)),
    Viewport: (x, y, width, height) => gl.viewport(x, y, width, height),
    Scissor: (x, y, width, height) => gl.scissor(x, y, width, height),
    Enable: (capability) => gl.enable(capability),
    Disable: (capability) => gl.disable(capability),
    BlendFunc: (source, destination) => gl.blendFunc(source, destination),
    ClearColor: (r, g, b, a) => gl.clearColor(r, g, b, a),
    Clear: (mask) => gl.clear(mask),
    DrawElements: (mode, count, type, offset) => gl.drawElements(mode, count, type, offset),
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
