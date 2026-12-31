// The part of OpenGL ES 3 the compositor uses. In a browser these are WebAssembly imports that call
// WebGL 2. A native host loads the same functions from its GLES library: ANGLE over Metal or
// Direct3D 11, or the system's own.
#pragma once

#include <cstdint>

namespace gl {
constexpr unsigned triangles = 0x0004, one = 1, oneMinusSourceAlpha = 0x0303, scissorTest = 0x0C11, blend = 0x0BE2,
                   unsignedShort = 0x1403, floating = 0x1406, texture2d = 0x0DE1, texture0 = 0x84C0,
                   arrayBuffer = 0x8892, elementArrayBuffer = 0x8893, streamDraw = 0x88E0, staticDraw = 0x88E4,
                   fragmentShader = 0x8B30, vertexShader = 0x8B31, linkStatus = 0x8B82, colorBufferBit = 0x4000;

#define LUDIC_GL(X)                                                                                                    \
  X(unsigned, CreateShader, (unsigned type))                                                                           \
  X(void, ShaderSource, (unsigned shader, int count, const char *const *text, const int *lengths))                     \
  X(void, CompileShader, (unsigned shader))                                                                            \
  X(unsigned, CreateProgram, ())                                                                                       \
  X(void, AttachShader, (unsigned program, unsigned shader))                                                           \
  X(void, BindAttribLocation, (unsigned program, unsigned index, const char *name))                                    \
  X(void, LinkProgram, (unsigned program))                                                                             \
  X(void, GetProgramiv, (unsigned program, unsigned name, int *value))                                                 \
  X(void, UseProgram, (unsigned program))                                                                              \
  X(int, GetUniformLocation, (unsigned program, const char *name))                                                     \
  X(void, Uniform1i, (int location, int value))                                                                        \
  X(void, Uniform1f, (int location, float value))                                                                      \
  X(void, Uniform2f, (int location, float x, float y))                                                                 \
  X(void, GenBuffers, (int count, unsigned *names))                                                                    \
  X(void, BindBuffer, (unsigned target, unsigned buffer))                                                              \
  X(void, BufferData, (unsigned target, std::intptr_t size, const void *data, unsigned usage))                         \
  X(void, EnableVertexAttribArray, (unsigned index))                                                                   \
  X(void, VertexAttribPointer,                                                                                         \
    (unsigned index, int size, unsigned type, unsigned char normalized, int stride, const void *offset))               \
  X(void, ActiveTexture, (unsigned unit))                                                                              \
  X(void, BindTexture, (unsigned target, unsigned texture))                                                            \
  X(void, Viewport, (int x, int y, int width, int height))                                                             \
  X(void, Scissor, (int x, int y, int width, int height))                                                              \
  X(void, Enable, (unsigned capability))                                                                               \
  X(void, Disable, (unsigned capability))                                                                              \
  X(void, BlendFunc, (unsigned source, unsigned destination))                                                          \
  X(void, ClearColor, (float r, float g, float b, float a))                                                            \
  X(void, Clear, (unsigned mask))                                                                                      \
  X(void, DrawElements, (unsigned mode, int count, unsigned type, const void *offset))

#ifdef __wasm__
#define LUDIC_GL_IMPORT(result, name, parameters)                                                                      \
  extern "C" [[clang::import_module("gl"), clang::import_name(#name)]] result gl##name parameters;                     \
  inline constexpr auto &name = gl##name;
#else
#define LUDIC_GL_IMPORT(result, name, parameters) inline result(*name) parameters = nullptr;
#endif
LUDIC_GL(LUDIC_GL_IMPORT)
#undef LUDIC_GL_IMPORT
} // namespace gl
