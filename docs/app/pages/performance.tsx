export function Performance() {
  return (
    <>
      <p className="eyebrow">PERFORMANCE / REPRODUCIBLE WORKLOADS</p>
      <h1>Measure your target.</h1>

      <p className="lead">
        Compare retained and virtualized collections, or run the original HUD workloads, then download the raw samples,
        configuration, source revision and environment. The page runs no game world. A completed microbenchmark is one
        piece of qualification evidence.
      </p>

      <form id="performance-options">
        <label>
          Workload suite
          <select name="suite" defaultValue="collections-v1">
            <option value="hud-v1">Original HUD baseline / v1</option>
            <option value="collections-v1">Virtual collections / v1</option>
          </select>
        </label>
        <label>
          Workload order
          <select name="order">
            <option value="forward">Forward</option>
            <option value="reverse">Reverse</option>
          </select>
        </label>
        <label className="profile-option">
          <input name="profile" type="checkbox" /> Include frame-stage profiles (adds overhead)
        </label>
        <label>
          Hardware model (operator supplied)
          <input name="hardware" placeholder="e.g. iPhone model / desktop GPU" maxLength={160} />
        </label>
        <label>
          Samples per workload
          <input name="frames" type="number" defaultValue="120" min="2" max="3600" required />
        </label>
        <label>
          CPU frame p95 budget (ms)
          <input name="cpu" type="number" min="0.001" step="any" placeholder="Optional" />
        </label>
        <label>
          Frame interval p95 budget (ms)
          <input name="interval" type="number" min="0.001" step="any" placeholder="Optional" />
        </label>
        <button id="performance-start" type="submit">
          Run workloads
        </button>
        <button id="performance-stop" type="button" disabled>
          Stop
        </button>
      </form>

      <output id="performance-status" data-island="" aria-live="polite">
        Ready. Keep this tab visible while acquiring results.
      </output>

      <div className="performance-stage" data-island="">
        <canvas id="performance-canvas" aria-label="Performance workload preview" />
      </div>

      <div id="performance-results" aria-label="Measurement summaries" />
      <a id="performance-download" hidden>
        Download JSON evidence
      </a>

      <details>
        <summary>Raw report</summary>
        <pre id="performance-json" data-island="" tabIndex={0} />
      </details>

      <section className="method">
        <h2>Virtual collections</h2>
        <p>
          The collection suite compares 400 and 4,000 retained rows with matching virtualized lists, then probes a
          40,000-item virtualized list. Contents, fonts, viewport, row sizes, padding and scroll trace match within each
          pair. The 40,000-item probe has no retained comparator. Commands are applied before the measured frame, so
          synchronous window commits are included. The trace advances 12 CSS pixels per frame and jumps to distant
          regions every 30 requested frames. Mounted node counts and actual offsets are retained. Initial item indexing
          and application data remain linear in item count.
        </p>
        <p>
          Run several times, alternate the workload order, and compare matching configurations. Enable stage profiles to
          investigate layout, scroll/window commits, paint/submission and accessibility work; use a separate unprofiled
          run for your timing budget. The <a href="/guide/#virtualization">collection guide</a> explains selection,
          focus and the fixed-height contract.
        </p>
        <h2>Original HUD baseline</h2>
        <p>
          Each workload warms up for 20 frames, then records the requested sample count. Static HUD and responsive
          layout use 96 cards, telemetry uses 48 cards updated every six frames, and inventory scroll uses 400 retained
          rows with deterministic focus targets. Two root-local atlas registrations exercise an ASCII primary face and
          Latin-1 fallback. The responsive workload alternates a 360/960 CSS-pixel width, constrained by the available
          container. Five scene creation/teardown cycles follow.
        </p>
        <p>
          <strong>CPU frame time</strong> is elapsed time around <code>ui.frame()</code>, including layout, painting,
          accessibility synchronization and WebGL submission. <strong>Frame intervals</strong> are requestAnimationFrame
          timestamp differences. <strong>Render-to-commit</strong> records scheduling latency through a React layout
          effect. These are distinct measurements; none measures GPU execution or confirms presentation. Raw samples use
          milliseconds and summaries use nearest-rank percentiles.
        </p>
        <p>
          With <code>profile: true</code>, <code>layoutPasses</code> counts layout calculations. When only paint or
          scroll offsets change, built-in backends reuse the last boxes and can report zero passes. Input and scrolling
          still update. Mounting new virtual rows requires a layout pass before those rows are painted.
        </p>
        <p>
          The initial setup duration uses the browser's existing cache state. No cold-cache claim is made. The harness
          does not measure heap or GPU memory; removing every accessibility mirror is only a teardown check. A hidden
          tab or lost context stops the run. Set budgets for your device and workload before running; absent budgets are
          reported as <code>not-set</code>.
        </p>
        <p>
          Reports identify repository source, which can differ from the npm release with the same package version. A
          revision ending in <code>-dirty</code> means local changes were present at build time. CI uses short
          software-rendered smoke runs to check the report contract and cleanup; timing thresholds are left unset.
        </p>
        <h2>Recorded desktop baseline</h2>
        <p>
          A Chrome 156 / Apple M3 run acquired 120 samples per workload and five teardown cycles. CPU frame-call p95 was
          9.5 ms for the static HUD and 26.9 ms for the 400-row inventory. These UI-only results motivate profiling
          large collections; they do not establish the cause of the difference. Budgets were unset. Read the{' '}
          <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/QUALIFICATION_RESULTS.md">
            environment, source revision and qualification status
          </a>
          , or download the <a href="/performance/desktop-m3-chrome-2026-10-27.json">original JSON</a> and{' '}
          <a href="/performance/desktop-m3-chrome-2026-10-27.sha256">checksum</a> before comparing results.
        </p>
        <h2>Measured collection comparison</h2>
        <p>
          Three isolated Chrome 156 / Apple M3 runs measured 4,000 retained rows at 49.4–54.5 ms CPU frame-call p95,
          compared with 2.7–3.5 ms for the matching virtualized list. The 400/4,000/40,000-item virtualized cases all
          met the supplied 4 ms p95 budget on that machine; a separate diagnostic recorded 51–63 mounted nodes. These
          are UI-only, repository-source results with uncontrolled background applications and caches.
        </p>
        <p>
          Download the original <a href="/performance/collections-m3-chrome-2026-10-27/run-1.json">run 1</a>,{' '}
          <a href="/performance/collections-m3-chrome-2026-10-27/run-2.json">run 2</a>,{' '}
          <a href="/performance/collections-m3-chrome-2026-10-27/run-3.json">run 3</a>,{' '}
          <a href="/performance/collections-m3-chrome-2026-10-27/diagnostic.json">diagnostic profiles</a> and{' '}
          <a href="/performance/collections-m3-chrome-2026-10-27/diagnostic.trace.json.gz">Chrome trace</a>. Each has a
          sibling <code>.sha256</code>. Read the{' '}
          <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/QUALIFICATION_RESULTS.md">
            exact source, budget results and limits
          </a>
          . Compare matching collection configurations, rather than the historical focus-driven baseline.
        </p>
        <h2>Complete device qualification</h2>
        <p>
          Also exercise both <a href="/play/">playable integrations</a> and the{' '}
          <a href="/components/">component catalogue</a>, including touch, rotation, background/resume, context
          recovery, screen readers and a 30-minute session. Follow the{' '}
          <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/DEVICE_QUALIFICATION.md">
            qualification protocol
          </a>{' '}
          and{' '}
          <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/PERFORMANCE.md">
            measurement instructions
          </a>
          . Physical iOS/Android and assistive-technology qualification remain incomplete until actual results are
          acquired.
        </p>
      </section>
    </>
  );
}
