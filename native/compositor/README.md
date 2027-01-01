# Compositor

The retained compositor from [docs/THREADING.md](../../docs/THREADING.md), in portable C++23.
It is phase 1 of that design. **The package does not use it yet.**

| File                                           | What it does                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [frame.hpp](frame.hpp)                         | Reads [retained layer frames](../../docs/PORTABILITY.md#retained-layer-protocol). The macOS host uses it too |
| [messages.hpp](messages.hpp)                   | Everything that crosses between an application and its compositor                                            |
| [scene.hpp](scene.hpp)                         | The last good picture, and the springs and scrolling that move it                                            |
| [scroll.hpp](scroll.hpp)                       | One scroll offset: coasting, and the bounce at an end                                                        |
| [compositor.hpp](compositor.hpp)               | Handles messages for one root. It draws through a painter                                                    |
| [executor.hpp](executor.hpp)                   | Runs a compositor on the caller's thread or on its own                                                       |
| [painter.hpp](painter.hpp)                     | Draws a scene with OpenGL ES 3, which a browser offers as WebGL 2                                            |
| [gl.hpp](gl.hpp)                               | The OpenGL ES functions it uses, in a table for each painter                                                 |
| [geometry.hpp](geometry.hpp)                   | Rectangles and transforms                                                                                    |
| [shaders.hpp](shaders.hpp)                     | The web renderer's shaders, generated from `src/gfx/batch.ts` by `node tools/compositor/shaders.ts`          |
| [offscreen.hpp](offscreen.hpp)                 | An OpenGL ES context without a window, from ANGLE or Mesa                                                    |
| [contract.cpp](contract.cpp)                   | Tests of frames and motion                                                                                   |
| [executor-contract.cpp](executor-contract.cpp) | The same tests on both executors, with a painter that only records                                           |
| [gl-contract.cpp](gl-contract.cpp)             | Draws with the real graphics library and checks the pixels                                                   |

Springs and other motion come from [native/engine/motion](../engine/motion), unchanged.

## Rules

- **No exceptions.** The same code becomes a WebAssembly module, so a failure is a value.
- **A refused frame changes nothing.** The last good frame stays complete and on screen.
- **A frame owns what it draws.** Releasing an image does not take it away from a frame that shows it.
- **A refused commit is reported.** So is every later commit built on it, until one that stands alone.
- **Motion is a formula of time.** A late picture shows where things should be by now.
- **No global state.** Each root has a compositor, a table of OpenGL functions and, with ANGLE, an EGL
  display of its own.
- **A layer fades as a group.** Shapes that overlap inside it do not show through each other. One shape
  alone needs no extra pass.

## Not drawn yet

The painter draws every shape, image, glyph, glow, line and treated surface of the shared shaders. These
need more than that:

- Backdrop blur and inner glow.
- Text shaped by the platform (`textRun`). A frame that contains it is refused.
- Timelines, state blends and values bound to motion inside a layer, such as the progress of a ring. Springs
  move a layer's position, scale, rotation and opacity.
- Even edges under uneven scale. A shape scaled more in one direction has a softer edge in that direction.

## Test

It needs Clang and CMake, and Ninja on Windows. The tests that draw use the ANGLE of Playwright's WebKit on
macOS (`npx playwright install webkit`), the copy that [angle.sh](../../tools/compositor/angle.sh) fetches on Windows, and Mesa on Linux. `--sanitize` adds the address, undefined-behavior and
thread sanitizers.

```sh
npm run compositor:test -- --sanitize
```
