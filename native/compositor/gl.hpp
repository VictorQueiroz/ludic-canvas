// The part of OpenGL ES 3 the compositor uses. A browser implements it with WebGL 2; a native host loads
// it from ANGLE or Mesa. Each painter keeps its own table, so two roots can use different libraries.
#pragma once

#include <cstdint>

namespace lc::compositor::gl {
constexpr unsigned triangles = 0x0004, one = 1, oneMinusSourceAlpha = 0x0303, scissorTest = 0x0C11, blend = 0x0BE2,
                   unsignedByte = 0x1401, unsignedShort = 0x1403, floating = 0x1406, rgba = 0x1908,
                   colorBufferBit = 0x4000, texture2d = 0x0DE1, texture0 = 0x84C0, magFilter = 0x2800,
                   minFilter = 0x2801, wrapS = 0x2802, wrapT = 0x2803, maximumTextureSize = 0x0D33,
                   arrayBuffer = 0x8892, elementArrayBuffer = 0x8893, streamDraw = 0x88E0, staticDraw = 0x88E4,
                   fragmentShader = 0x8B30, vertexShader = 0x8B31, linkStatus = 0x8B82, framebuffer = 0x8D40,
                   colorAttachment0 = 0x8CE0, framebufferComplete = 0x8CD5;
constexpr int linear = 0x2601, clampToEdge = 0x812F;

// X(result, name without "gl", parameters)
#define LC_GL_FUNCTIONS(X)                                                                                   \
  X(unsigned, CreateShader, (unsigned type))                                                                 \
  X(void, ShaderSource, (unsigned shader, int count, const char *const *text, const int *lengths))           \
  X(void, CompileShader, (unsigned shader))                                                                  \
  X(void, DeleteShader, (unsigned shader))                                                                   \
  X(unsigned, CreateProgram, ())                                                                             \
  X(void, AttachShader, (unsigned program, unsigned shader))                                                 \
  X(void, BindAttribLocation, (unsigned program, unsigned index, const char *name))                          \
  X(void, LinkProgram, (unsigned program))                                                                   \
  X(void, GetProgramiv, (unsigned program, unsigned name, int *value))                                       \
  X(void, UseProgram, (unsigned program))                                                                    \
  X(void, DeleteProgram, (unsigned program))                                                                 \
  X(int, GetUniformLocation, (unsigned program, const char *name))                                           \
  X(void, Uniform1i, (int location, int value))                                                              \
  X(void, Uniform1f, (int location, float value))                                                            \
  X(void, Uniform2f, (int location, float x, float y))                                                       \
  X(void, Uniform4f, (int location, float x, float y, float z, float w))                                      \
  X(void, GenBuffers, (int count, unsigned *names))                                                          \
  X(void, BindBuffer, (unsigned target, unsigned buffer))                                                    \
  X(void, BufferData, (unsigned target, std::intptr_t size, const void *data, unsigned usage))               \
  X(void, DeleteBuffers, (int count, const unsigned *names))                                                 \
  X(void, EnableVertexAttribArray, (unsigned index))                                                         \
  X(void, VertexAttribPointer,                                                                               \
    (unsigned index, int size, unsigned type, unsigned char normalized, int stride, const void *offset))     \
  X(void, GetIntegerv, (unsigned name, int *value))                                                          \
  X(void, GenTextures, (int count, unsigned *names))                                                         \
  X(void, ActiveTexture, (unsigned unit))                                                                    \
  X(void, BindTexture, (unsigned target, unsigned texture))                                                  \
  X(void, TexImage2D,                                                                                        \
    (unsigned target, int level, int internal, int width, int height, int border, unsigned format,           \
     unsigned type, const void *pixels))                                                                     \
  X(void, TexSubImage2D,                                                                                     \
    (unsigned target, int level, int x, int y, int width, int height, unsigned format, unsigned type,        \
     const void *pixels))                                                                                    \
  X(void, CopyTexSubImage2D,                                                                                 \
    (unsigned target, int level, int x, int y, int left, int bottom, int width, int height))                 \
  X(void, TexParameteri, (unsigned target, unsigned name, int value))                                        \
  X(void, DeleteTextures, (int count, const unsigned *names))                                                \
  X(void, GenFramebuffers, (int count, unsigned *names))                                                     \
  X(void, BindFramebuffer, (unsigned target, unsigned framebuffer))                                          \
  X(void, FramebufferTexture2D,                                                                              \
    (unsigned target, unsigned attachment, unsigned kind, unsigned texture, int level))                      \
  X(unsigned, CheckFramebufferStatus, (unsigned target))                                                     \
  X(void, DeleteFramebuffers, (int count, const unsigned *names))                                            \
  X(void, Viewport, (int x, int y, int width, int height))                                                   \
  X(void, Scissor, (int x, int y, int width, int height))                                                    \
  X(void, Enable, (unsigned capability))                                                                     \
  X(void, Disable, (unsigned capability))                                                                    \
  X(void, BlendFunc, (unsigned source, unsigned destination))                                                \
  X(void, ClearColor, (float r, float g, float b, float a))                                                  \
  X(void, Clear, (unsigned mask))                                                                            \
  X(void, DrawElements, (unsigned mode, int count, unsigned type, const void *offset))

// A declaration cannot have the parentheses this check asks for.
// NOLINTBEGIN(bugprone-macro-parentheses)
struct Functions {
#define LC_GL_MEMBER(result, name, parameters) result(*name) parameters = nullptr;
  LC_GL_FUNCTIONS(LC_GL_MEMBER)
#undef LC_GL_MEMBER
};

/** Fills a table. `find` returns the address of a function, or null. False if one is missing. */
template <class Find> bool load(Functions &functions, const Find &find) {
  bool complete = true;
#define LC_GL_LOAD(result, name, parameters)                                                                 \
  functions.name = reinterpret_cast<result(*) parameters>(find("gl" #name));                                 \
  complete = complete && functions.name != nullptr;
  LC_GL_FUNCTIONS(LC_GL_LOAD)
#undef LC_GL_LOAD
  return complete;
}
// NOLINTEND(bugprone-macro-parentheses)
} // namespace lc::compositor::gl
