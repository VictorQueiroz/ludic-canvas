# One C++23 core, thin platform adapters

**Status: in progress. Steps 1 and 2 below are done. Lanes are built and tested, but nothing in the package uses them yet.**
Tracker: [#88](https://github.com/VictorQueiroz/ludic-canvas/issues/88).

## Recommendation

**Write platform-independent work once, as C++23 _services_, and let small adapters decide where they run.** CMake and
wasi-sdk build the same sources for native targets and WebAssembly. There is no Emscripten.

A service keeps its own state, receives messages and the time, and answers with messages. It never blocks, never asks for
the time and never starts a thread. That makes it run unchanged:

| Where                  | What runs the service                                       | Waiting and time                   |
| ---------------------- | ----------------------------------------------------------- | ---------------------------------- |
| macOS, Linux, Windows  | A `std::thread`                                             | A condition variable, steady clock |
| Web page               | A Web Worker with its own WebAssembly instance              | Messages and timers                |
| Node.js 26             | A `worker_threads` worker with its own instance             | Messages and timers                |
| Any of them, no thread | The caller's own thread                                     | The caller's frame loop            |
| Other WASI runtimes    | The same module, called by the embedder. It imports nothing | The embedder                       |

## Why not simply `std::thread` everywhere?

Because it cannot be the base on the web:

- `std::thread` in WebAssembly needs shared memory. A page gets that only with isolation headers, which break some
  embedded content, and Safari lacks the milder `credentialless` variant.
- The standard behind it is ending. [wasi-threads](https://github.com/WebAssembly/wasi-threads) calls itself a legacy
  proposal, and [Wasmtime 47 removed it](https://github.com/bytecodealliance/wasmtime/pull/13558).
- A page's main thread may not block, so code that takes locks or joins threads fails there.

Measurements agree: transferred messages were as smooth as shared memory in
[every test](THREADING.md#what-was-measured). A service gives up sharing memory between threads, and in return the same
code runs everywhere.

## Lanes: how many threads, and who shares them

A _lane_ is one thread that runs services one at a time. Lane 0 is the caller. A service stays on its lane, so it needs no
locks. Many services share few lanes, so ten roots do not start ten threads.

The default is `clamp(hardware - 2, 1, 4)` extra lanes: one thread stays for the caller and one for the system. A two-core
machine still gets one, because its purpose is to keep working while the caller is busy, not to be faster. An application
can choose `inline` or a number. A number never exceeds the hardware. The policy is C++ on every platform, so it exists once.

Each application creates its host. There is no global one.

## Layers

```text
Application, React, text fields, accessibility          platform or JavaScript
─────────────────────────────────────────────────────────────────────────────
Services: compositor, motion, layout, batching          C++23, no platform calls
Contracts: Service, Host, Surface, Gpu                  C++23 headers
─────────────────────────────────────────────────────────────────────────────
Adapters                                                as thin as possible
  Execution    std::thread · Web Worker · worker_threads · inline
  Transport    queue in memory · transferred buffers · shared memory (optional)
  Graphics     OpenGL ES through ANGLE or Mesa · WebGL 2 · WebGL 1 · WebGPU
  Clock        display link · animation frames · timer
```

An adapter may translate, wait and report. It may not decide: rules about order, placement and limits belong to the core,
where one test covers every platform.

| Capability        | Today                                                                | Next                                                                      |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Threads, messages | Written for the compositor only                                      | Lanes, for every service                                                  |
| WebGL 2, GLES 3   | The C++ painter calls a table of GL functions                        | Unchanged                                                                 |
| WebGL 1           | TypeScript only                                                      | The same C++ painter: it uses only functions and shaders that WebGL 1 has |
| WebGPU            | TypeScript only, a separate batch and shader                         | A second `Gpu` under the same painter                                     |
| Shared memory     | Measured, not shipped                                                | An optional transport that only replaces how bytes travel                 |
| WebAssembly       | One loader, and a declared import list for each of the three modules | Unchanged. The modules stay separate                                      |

Audio is out of scope.

[src/wasm/load.ts](../src/wasm/load.ts) is the only code that compiles and starts modules, on a page, in a worker and in
Node.js. [src/wasm/imports.ts](../src/wasm/imports.ts) lists what each module asks of its host. The compiler holds the
adapters to those lists, and a test holds the packaged modules to them, so a new import cannot appear unnoticed.

## What stays outside C++

React, text fields, accessibility and the browser's own scrolling stay with the platform, because only the platform can
provide them. Yoga stays on React's thread, because measuring text must answer at once.

Other work moves from TypeScript to C++ only with a measured gain, or when it removes a second implementation.

## One painter

**The C++ painter replaces the TypeScript WebGL and WebGPU renderers, in steps.** Today every effect is written up to four
times: WebGL and WebGPU in TypeScript, the C++ painter, and Skia. One painter gives the most freedom, because where it
runs and what it draws with become separate choices:

- **Any thread.** Inline on the page, in a worker, or on a native thread.
- **Any graphics API.** The painter decides what to draw. A small `Gpu` contract below it holds only textures, buffers,
  targets and draws. OpenGL and WebGPU each implement it once, and another API needs no new effects code.
- **Any context.** An application that supplies its own WebGL context gets the painter inline on that context. It saves and
  restores the state it changes, as the TypeScript renderer does now.
- **Any renderer.** The public `RenderContext` contract stays, so an application or a host can still bring its own.

The package already needs WebAssembly for layout, so this adds no new requirement to a browser. It does add a call from
WebAssembly to JavaScript for every graphics call, and about 60 KB compressed for pages that use no compositor now.

A TypeScript renderer is removed only when its replacement:

1. draws everything it draws. Browsers have no platform-shaped text today;
2. matches its pixels within the limits used today, including on a supplied context and after a lost one;
3. is no slower on real devices, including a phone, as
   [#134](https://github.com/VictorQueiroz/ludic-canvas/issues/134) requires;
4. has been the default for one minor release, with the old renderer still available as an option.

## Steps

Each ships alone and can be reverted alone.

| Step | Work                                                                               | Done when                                                                     |
| ---- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1    | Lanes: services, placement policy, native, inline, Web Worker and Node adapters    | One set of scenarios passes on all of them                                    |
| 2    | One loader for the three modules                                                   | Their import lists are tested, and the three old loaders are gone             |
| 3    | The compositor as a service, after #318 and #319 land                              | Its contracts pass unchanged, and its own executors are gone                  |
| 4    | The `Gpu` contract, with OpenGL as its first implementation, and WebGL 1           | The painter's tests pass on both WebGL versions, and its pixels do not change |
| 5    | Missing effects, then the painter inline on the page and on a supplied context     | Pixels match the TypeScript WebGL renderer                                    |
| 6    | WebGPU as the second implementation                                                | Pixels match WebGL 2 within the limits used today                             |
| 7    | The C++ painter by default, then remove the TypeScript renderers and Skia's shapes | The four conditions above, separately for each renderer                       |

## Limits

- Each web lane has its own WebAssembly instance, so it costs memory and start-up time, and state cannot move between lanes.
- A service on a busy lane delays the others there. Placement counts services, not how much work they do.
- A browser can throttle timers in hidden pages, and workers start asynchronously. A reminder carries its deadline, so a
  service can tell how late it is.
- A trap in WebAssembly ends its lane. The host reports it and stops the services there. It does not restart them, because
  only the application knows their state.

## Test

It needs Clang and CMake, Ninja on Windows, and the WASI SDK for the WebAssembly part. The package does not contain this
module yet, so the browser test uses the one the first command builds.

```sh
npm run platform:test -- --sanitize
npm run test:browser -- lanes.spec.ts
```
