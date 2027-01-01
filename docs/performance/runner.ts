import { createUI, defaultAssets, type AtlasJson, type UIRoot, type FrameProfile } from 'ludic-canvas';
import { version } from '../../package.json';
import { evaluateBudgets, summarize, type PerformanceBudgets } from './report.ts';
import { renderCommitted, workloadElement, workloads, workloadSizes, workloadVersion } from './workloads.tsx';
import {
  collectionWorkloads,
  createCollectionWorkload,
  collectionOffset,
  type CollectionWorkload,
} from './collections.tsx';
import type { Workload } from './workloads.tsx';
import { present } from '../../src/present.ts';

declare const __LUDIC_REVISION__: string;
export interface BenchmarkOptions {
  signal: AbortSignal;
  hardwareLabel?: string;
  execution?: 'interactive-browser' | 'automated-browser' | 'ci-software-rendering';
  sampleFrames?: number;
  warmupFrames?: number;
  lifecycleCycles?: number;
  budgets?: PerformanceBudgets;
  /** Optional stage measurements. Compare only runs with the same setting. */
  profile?: boolean;
  suite?: 'hud-v1' | 'collections-v1';
  order?: 'forward' | 'reverse';
  /** What draws. 'worker' uses the compositor and fails rather than falling back to the page. Default: 'webgl1'. */
  drawing?: 'webgl1' | 'webgl2' | 'worker';
  onProgress?: (message: string) => void;
}
function countNodes(value: unknown): number {
  const node = value as { c?: unknown[] };
  return 1 + (node.c ?? []).reduce<number>((count, child) => count + countNodes(child), 0);
}
function nextFrame(signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      cancelAnimationFrame(id);
      reject(signal.reason ?? new Error('Benchmark stopped'));
    };
    const id = requestAnimationFrame((now) => {
      signal.removeEventListener('abort', abort);
      resolve(now);
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener('abort', abort);
      abort();
    }
  });
}
function integer(value: number, min: number, max: number) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`Expected an integer from ${min} to ${max}`);
  return value;
}

/** The graphics hardware, read from a context of its own so that the measured canvas stays as it is. */
function graphics() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) throw new Error('Reference WebGL context unavailable');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}

/** UI-only browser microbenchmark; no gl.finish(), GPU timers or inferred hardware certification. */
export async function runBenchmark(canvas: HTMLCanvasElement, options: BenchmarkOptions) {
  const sampleFrames = integer(options.sampleFrames ?? 120, 2, 3600);
  const warmupFrames = integer(options.warmupFrames ?? 20, 1, 300);
  const lifecycleCycles = integer(options.lifecycleCycles ?? 5, 1, 50);
  const budgets = options.budgets ?? {};
  const suite = options.suite ?? 'hud-v1';
  if (suite !== 'hud-v1' && suite !== 'collections-v1') throw new Error('Unknown workload suite');
  const order = options.order ?? 'forward';
  if (order !== 'forward' && order !== 'reverse') throw new Error('Unknown workload order');
  const selectedWorkloads = [...(suite === 'collections-v1' ? collectionWorkloads : workloads)];
  if (order === 'reverse') selectedWorkloads.reverse();
  const drawing = options.drawing ?? 'webgl1';
  if (drawing !== 'webgl1' && drawing !== 'webgl2' && drawing !== 'worker') throw new Error('Unknown drawing path');
  evaluateBudgets([0], [0], budgets);
  const signal = options.signal;
  signal.throwIfAborted();
  const parent = present(canvas.parentElement, 'parentElement');
  const previousWidth = canvas.style.width;
  const metrics = (await (await fetch(defaultAssets.fontMetrics, { signal })).json()) as AtlasJson;
  const ascii: AtlasJson = {
    ...metrics,
    glyphs: metrics.glyphs.filter((glyph) => glyph.unicode <= 126),
    kerning: metrics.kerning?.filter((pair) => pair.unicode1 <= 126 && pair.unicode2 <= 126),
  };
  const fonts = [
    { name: 'interface', atlas: defaultAssets.fontAtlas, metrics: ascii },
    { name: 'latin', atlas: defaultAssets.fontAtlas, metrics },
  ];
  const errors: string[] = [];
  const diagnostics: unknown[] = [];
  const roots = new Set<UIRoot>();
  const create = async () => {
    const root = await createUI({
      canvas,
      scrollMode: 'canvas',
      // Software graphics are allowed so that CI can check the structure of a report. They are no evidence.
      ...(drawing === 'worker' ? { compositor: { software: true } } : { renderer: drawing }),
      fonts,
      autoStart: false,
      profile: options.profile ?? false,
      signal,
      maxDpr: 2,
      reducedMotion: true,
      onError: (error) => errors.push(String(error)),
      onFontDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    roots.add(root);
    const { backend, skipped } = present(root.rendererInfo, 'rendererInfo');
    if (backend !== (drawing === 'worker' ? 'compositor' : drawing))
      throw new Error(`Requested ${drawing}, but ${backend} draws: ${skipped.join(', ')}`);
    return root;
  };
  const destroy = (root: UIRoot) => {
    root.destroy();
    roots.delete(root);
  };
  const check = () => {
    signal.throwIfAborted();
    if (document.visibilityState !== 'visible')
      throw new Error('Keep this tab visible; background runs are not comparable');
    if (errors.length) throw new Error(`Renderer errors: ${errors.join('; ')}`);
  };
  try {
    check();
    canvas.style.width = '960px';
    const initializedAt = performance.now();
    const root = await create();
    const initializationMs = performance.now() - initializedAt;
    const { backend } = present(root.rendererInfo, 'rendererInfo');
    const environment = {
      hardwareLabel: options.hardwareLabel?.trim() || 'not-recorded',
      execution: options.execution ?? 'interactive-browser',
      userAgent: navigator.userAgent,
      language: navigator.language,
      hardwareConcurrency: navigator.hardwareConcurrency,
      devicePixelRatio,
      gpu: graphics(),
      viewport: { width: innerWidth, height: innerHeight },
    };
    const results = [];
    let nextId = 0;
    for (const workload of selectedWorkloads) {
      check();
      options.onProgress?.(`Running ${workload}`);
      canvas.style.width = '960px';
      const collection =
        suite === 'collections-v1' ? createCollectionWorkload(workload as CollectionWorkload) : undefined;
      const commitMs = [
        await renderCommitted(root, collection?.element ?? workloadElement(workload as Workload), signal),
      ];
      const cpuFrameMs: number[] = [],
        frameIntervalMs: number[] = [],
        drawCalls: number[] = [];
      const dimensions: { width: number; height: number; dpr: number }[] = [];
      const profiles: FrameProfile[] = [];
      const frames: {
        id: number;
        rafMs: number;
        startMs: number;
        returnMs: number;
        drawCalls: number;
        textureBytes: number;
      }[] = [];
      const inputs: { timeMs: number; beforeFrame: number | null; focus?: string; scrollTo?: number }[] = [];
      const commits = [{ beforeFrame: null as number | null, durationMs: present(commitMs[0], 'first commit') }];
      const offsets: { requested: number; actual: number; jump: boolean }[] = [];
      let previous = 0;
      const startedAt = performance.now();
      for (let i = -warmupFrames; i < sampleFrames; i++) {
        check();
        if (workload === 'telemetry' && i % 6 === 0) {
          const elapsed = await renderCommitted(root, workloadElement(workload, i + warmupFrames), signal);
          if (i >= 0) {
            commits.push({ beforeFrame: nextId, durationMs: elapsed });
            commitMs.push(elapsed);
          }
        }
        if (workload === 'responsive-layout')
          canvas.style.width = Math.floor((i + warmupFrames) / 6) % 2 ? '360px' : '960px';
        const now = await nextFrame(signal);
        check();
        const requestedOffset = collection
          ? collectionOffset(
              i + warmupFrames,
              Math.max(0, collection.totalHeight - canvas.getBoundingClientRect().height),
            )
          : 0;
        if (collection) {
          if (i >= 0) inputs.push({ timeMs: performance.now(), beforeFrame: nextId, scrollTo: requestedOffset });
          collection.scroll.scrollTo(requestedOffset);
        }
        const start = performance.now();
        const frame = root.frame(now);
        const returned = performance.now();
        const elapsed = returned - start;
        if (frame.contextLost) throw new Error('Context lost; repeat after recovery');
        if (workload === 'inventory-scroll' && i % 6 === 0) {
          const focus = `bench-item-${((i + warmupFrames) * 37) % workloadSizes[workload]}`;
          // Focus is requested after this frame; there might be no subsequent sample.
          if (i >= 0)
            inputs.push({ timeMs: performance.now(), beforeFrame: i + 1 < sampleFrames ? nextId + 1 : null, focus });
          if (!root.focus(focus)) throw new Error('Inventory focus/scroll workload could not reach its target');
        }
        if (i >= 0) {
          frames.push({
            id: nextId++,
            rafMs: now,
            startMs: start,
            returnMs: returned,
            drawCalls: frame.drawCalls,
            textureBytes: frame.textureBytes,
          });
          cpuFrameMs.push(elapsed);
          drawCalls.push(frame.drawCalls);
          dimensions.push({ width: frame.cssWidth, height: frame.cssHeight, dpr: frame.dpr });
          if (frame.profile) profiles.push(frame.profile);
          if (collection) {
            const actual = collection.scroll.getSnapshot().offset;
            if (Math.abs(actual - requestedOffset) > 0.1)
              throw new Error('Collection scroll trace did not settle in the measured frame');
            offsets.push({ requested: requestedOffset, actual, jump: (i + warmupFrames) % 30 === 0 });
          }
          if (previous) frameIntervalMs.push(now - previous);
          previous = now;
        }
      }
      if (profiles.length !== (options.profile ? sampleFrames : 0))
        throw new Error('Unexpected or incomplete stage profile');
      results.push({
        root: 0,
        frames,
        inputs,
        commits,
        stages: options.profile ? 'collected' : 'not-collected',
        workload,
        items: collection?.count ?? workloadSizes[workload as Workload],
        nodes: countNodes(root.inspect()),
        durationMs: performance.now() - startedAt,
        cpuFrameMs: { summary: summarize(cpuFrameMs), samples: cpuFrameMs },
        frameIntervalMs: { summary: summarize(frameIntervalMs), samples: frameIntervalMs },
        renderToCommitMs: { summary: summarize(commitMs), samples: commitMs },
        maxDrawCalls: Math.max(...drawCalls),
        dimensions,
        ...(options.profile ? { profiles } : {}),
        ...(collection ? { offsets, mode: collection.virtual ? 'virtual' : 'retained' } : {}),
        budget: evaluateBudgets(cpuFrameMs, frameIntervalMs, budgets),
      });
    }
    destroy(root);
    const lifecycle = [];
    for (let cycle = 0; cycle < lifecycleCycles; cycle++) {
      check();
      options.onProgress?.(`Scene teardown ${cycle + 1}/${lifecycleCycles}`);
      const start = performance.now();
      const scene = await create();
      const initializeMs = performance.now() - start;
      await renderCommitted(scene, workloadElement('static-hud'), signal);
      if (scene.frame(await nextFrame(signal)).contextLost) throw new Error('Context lost during lifecycle workload');
      const nodes = countNodes(scene.inspect());
      const teardownAt = performance.now();
      destroy(scene);
      const destroyMs = performance.now() - teardownAt;
      const remainingMirrors = parent.querySelectorAll('[data-ludic-canvas="accessibility"]').length;
      if (remainingMirrors) throw new Error('Scene teardown left an accessibility surface attached');
      lifecycle.push({ root: cycle + 1, cycle, initializeMs, destroyMs, nodes, remainingMirrors });
    }
    check();
    return {
      schemaVersion: 2,
      path: {
        implementation: 'typescript',
        layout: 'yoga-wasm',
        thread: 'main',
        // React, layout and painting stay on the page's thread either way.
        backend,
        transport: drawing === 'worker' ? 'transferred-buffers' : 'direct',
        isolated: window.crossOriginIsolated === true,
        device: environment.hardwareLabel,
        fallback: 'none',
      },
      feedback: {
        clock: 'window.performance',
        timeOriginMs: performance.timeOrigin,
        gpuCompletion: 'unavailable',
        presentation: 'unavailable',
      },
      workloadVersion: suite === 'collections-v1' ? 'collections-1' : workloadVersion,
      suite,
      libraryVersion: version,
      distribution: 'repository-source',
      revision: __LUDIC_REVISION__,
      timestamp: new Date().toISOString(),
      qualification: 'microbenchmark-only',
      configuration: {
        sampleFrames,
        warmupFrames,
        lifecycleCycles,
        maxDpr: 2,
        budgets,
        profile: options.profile ?? false,
        order,
        scrollTrace:
          suite === 'collections-v1'
            ? '12 CSS pixels/frame; distant jumps every 30 requested frames; commands before frame timer'
            : 'legacy focus reveal after frame timer',
        fonts: 'Two copies of bundled Barlow: ASCII primary and Latin-1 fallback',
        worldRenderer: 'none',
        cacheState: 'uncontrolled-browser-cache',
        telemetryUpdateEveryFrames: 6,
      },
      measurementNotes: {
        cpuFrameMs:
          'Elapsed around ui.frame(); includes Yoga, paint, input mirror, GL submission and synchronous virtual-window React commits. Excludes GPU execution and React commits scheduled outside frame().',
        renderToCommitMs: 'Wall-clock scheduling latency through useLayoutEffect; not isolated React CPU time.',
        frameIntervalMs:
          'requestAnimationFrame timestamp intervals; includes browser scheduling and intervening work, not GPU timings or presentation confirmation.',
        memory: 'textureBytes is root texture cache accounting, not heap, process or GPU memory.',
        frames:
          'The rAF timestamp is a scheduling sample. startMs and returnMs enclose the CPU call, not GPU completion. beforeFrame identifies the next measured call, not proof of visible response.',
        lifecycle: 'Remaining accessibility surfaces only; zero mirrors does not prove absence of leaks.',
      },
      environment,
      initializationMs,
      results,
      lifecycle,
      errors,
      diagnostics,
    };
  } finally {
    for (const root of roots) root.destroy();
    canvas.style.width = previousWidth;
  }
}
export type BenchmarkReport = Awaited<ReturnType<typeof runBenchmark>>;
