# Compositor

The retained compositor from [docs/THREADING.md](../../docs/THREADING.md), in portable C++23.
It is phase 1 of that design. **The package does not use it yet.**

| File                         | What it does                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [frame.hpp](frame.hpp)       | Reads [retained layer frames](../../docs/PORTABILITY.md#retained-layer-protocol). The macOS host uses it too |
| [contract.cpp](contract.cpp) | Tests that need no thread, window or graphics card                                                           |

Springs and other motion come from [native/engine/motion](../engine/motion), unchanged.

## Rules

- **No exceptions.** The same code becomes a WebAssembly module, so a failure is a value.
- **A refused frame changes nothing.** The last good frame stays complete and on screen.
- **A frame owns what it draws.** Releasing an image does not take it away from a frame that shows it.
- **No global state.** Each root has a compositor of its own.

## Test

It needs Clang and CMake, and Ninja on Windows. `--sanitize` adds the address, undefined-behavior and
thread sanitizers.

```sh
npm run compositor:test -- --sanitize
```
