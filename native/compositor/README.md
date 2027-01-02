# Compositor

The retained compositor from [docs/THREADING.md](../../docs/THREADING.md), in portable C++23.
The package ships it as `assets/compositor.wasm`, and
[src/browser/compositor](../../src/browser/compositor) runs it in a worker for `createUI({ compositor: true })`.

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
| [egl.hpp](egl.hpp)                             | An OpenGL ES context from ANGLE or Mesa                                                                      |
| [run.hpp](run.hpp)                             | Text that the platform has shaped, and its glyphs                                                            |
| [glyphs.hpp](glyphs.hpp)                       | Pictures of those glyphs, packed into textures                                                               |
| [root-model.hpp](root-model.hpp)               | What a window shows around a picture: text fields, scrollbars and wheels                                     |
| [picture-root.hpp](picture-root.hpp)           | A root for a window that shows finished pictures itself, as the Linux host does                              |
| [offscreen.hpp](offscreen.hpp)                 | Draws without a window, and reads the pixels back                                                            |
| [macos](macos)                                 | A root in a view: a thread that follows the display, its pictures, and the text fields that move with them   |
| [contract.cpp](contract.cpp)                   | Tests of frames and motion                                                                                   |
| [executor-contract.cpp](executor-contract.cpp) | The same tests on both executors, with a painter that only records                                           |
| [gl-contract.cpp](gl-contract.cpp)             | Draws with the real graphics library and checks the pixels                                                   |
| [wire.hpp](wire.hpp)                           | Messages and results as arrays of numbers, for an application in JavaScript                                  |
| [web.cpp](web.cpp)                             | The compositor as a WebAssembly module. It needs no threads and no shared memory                             |
| [capture.cpp](capture.cpp)                     | Draws a file of messages on this machine and writes the pictures                                             |

Springs and other motion come from [native/engine/motion](../engine/motion), unchanged.

## Rules

- **No exceptions.** The same code becomes a WebAssembly module, so a failure is a value.
- **A refused frame changes nothing.** The last good frame stays complete and on screen.
- **A frame owns what it draws.** Releasing an image does not take it away from a frame that shows it.
- **A refused commit is reported.** So is every later commit built on it, until one that stands alone.
- **Motion is a formula of time.** A late picture shows where things should be by now.
- **No global state.** Each root has a compositor, a table of OpenGL functions and, with ANGLE, an EGL
  display of its own.
- **A layer can show on a surface of its own.** `Omit` leaves it out of the picture and `Capture` draws it alone,
  so that a browser can move a text field and the pixels around it together.
- **A picture can be drawn once.** `Sketch` draws commands that are not kept, for the tiles of a region that the
  browser scrolls. The retained picture stays as it was, and is due again. A sketch that cannot be drawn is
  refused as number 0.
- **A layer fades as a group.** Shapes that overlap inside it do not show through each other. One shape
  alone needs no extra pass.
- **A backdrop is a copy.** The painter copies the pixels under a blurred shape, then draws the shape with
  them. A layer that has drawn nothing yet copies what is below it. A layer with a backdrop fades each
  shape on its own, as the browser's renderer does.
- **The platform shapes its own text.** It hands over runs of placed glyphs, and the painter asks its `Font`
  for the picture of each glyph once for each size and quarter of a pixel. In a browser nothing does, and a
  frame with a run is refused.

## Not drawn yet

The painter draws everything that the shared shaders can. These
need more than that:

- Timelines, state blends and values bound to motion inside a layer, such as the progress of a ring. Springs
  move a layer's position, scale, rotation and opacity.
- Even edges under uneven scale. A shape scaled more in one direction has a softer edge in that direction.

## Test

It needs Clang and CMake, and Ninja on Windows. The tests that draw use the ANGLE that `npm run native:angle`
has built, if there is one. Otherwise they use the one of Playwright's WebKit on macOS
(`npx playwright install webkit`) and the copy that [angle.sh](../../tools/compositor/angle.sh) fetches on
Windows. Linux has Mesa. `--sanitize` adds the address, undefined-behavior and thread sanitizers.

```sh
npm run compositor:test -- --sanitize
```

## Compare pixels

The same 13 scenes go through the renderer the package ships, the WebAssembly module and the native program.
Two more, a spring and a scroll that bounces, go through the last two.

```sh
npm run compositor:compare
```

| Compared                                           | May differ by                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| Today's renderer and the module, in one browser    | 1 step of 255 in a channel                                        |
| The native program and a browser, both on Metal    | 1 step                                                            |
| The native program and a browser, on other drivers | 20 steps, and no more than 2% of the pixels by more than one step |

The module is the packaged one. To compare another build, name it in `COMPOSITOR_WASM`.

Drivers round differently at edges. The most measured was 18 steps, with Mesa's software renderer. Today's renderer differs as much between two of them. CI compares all
three on Linux, macOS and Windows.

## Package

CI builds `compositor.wasm` twice on Linux with the same WASI SDK as the other modules and compares the bytes with
`assets/compositor.wasm`. After a change to this folder or to `native/engine`, follow
the [source map](../../CONTRIBUTING.md#source-map) to replace it.

The first measurements in docs/THREADING.md come from the earlier prototype in
[tests/benchmarks/threading/compositor](../../tests/benchmarks/threading/compositor), which stays as it was measured.
Those of the packaged module come from [tests/benchmarks/threading/package](../../tests/benchmarks/threading/package).
