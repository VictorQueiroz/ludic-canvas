# Compositor

The retained compositor from [docs/THREADING.md](../../docs/THREADING.md), in portable C++23.
It is phase 1 of that design. **The package does not use it yet.**

| File                                           | What it does                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [frame.hpp](frame.hpp)                         | Reads [retained layer frames](../../docs/PORTABILITY.md#retained-layer-protocol). The macOS host uses it too |
| [messages.hpp](messages.hpp)                   | Everything that crosses between an application and its compositor                                            |
| [scene.hpp](scene.hpp)                         | The last good picture, and the springs and scrolling that move it                                            |
| [scroll.hpp](scroll.hpp)                       | One scroll offset: coasting, and the bounce at an end                                                        |
| [compositor.hpp](compositor.hpp)               | Handles messages for one root. Something else supplies the painter                                           |
| [executor.hpp](executor.hpp)                   | Runs a compositor on the caller's thread or on its own                                                       |
| [contract.cpp](contract.cpp)                   | Tests of frames and motion                                                                                   |
| [executor-contract.cpp](executor-contract.cpp) | The same tests on both executors, with a painter that only records                                           |

Springs and other motion come from [native/engine/motion](../engine/motion), unchanged.

## Rules

- **No exceptions.** The same code becomes a WebAssembly module, so a failure is a value.
- **A refused frame changes nothing.** The last good frame stays complete and on screen.
- **A frame owns what it draws.** Releasing an image does not take it away from a frame that shows it.
- **A refused commit is reported.** So is every later commit built on it, until one that stands alone.
- **Motion is a formula of time.** A late picture shows where things should be by now.
- **No global state.** Each root has a compositor of its own.

## Test

It needs Clang and CMake, and Ninja on Windows. `--sanitize` adds the address, undefined-behavior and
thread sanitizers.

```sh
npm run compositor:test -- --sanitize
```
