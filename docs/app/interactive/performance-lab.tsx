import { useCallback, useEffect, useRef, useState } from 'react';
import { present } from '../../../src/present.ts';
import { pauseDocs, resumeDocs } from '../../canvas/index.ts';
import type { BenchmarkOptions, BenchmarkReport } from '../../performance/runner.ts';

const columns = ['Workload', 'Nodes', 'CPU frame p95', 'Interval p95', 'Draw calls (max)', 'Budget'];

function Summary({ report }: { report: BenchmarkReport }) {
  return (
    <table>
      <thead>
        <tr>
          {columns.map((label) => (
            <th key={label} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {report.results.map((result) => (
          <tr key={result.workload}>
            <td>{result.workload}</td>
            <td>{result.nodes}</td>
            <td>{`${result.cpuFrameMs.summary.p95.toFixed(2)} ms`}</td>
            <td>{`${result.frameIntervalMs.summary.p95.toFixed(2)} ms`}</td>
            <td>{result.maxDrawCalls}</td>
            <td>{result.budget.status}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function readOptions(form: HTMLFormElement): Omit<BenchmarkOptions, 'signal'> {
  const data = new FormData(form);
  const entry = (name: string) => {
    const value = data.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const budgets: NonNullable<BenchmarkOptions['budgets']> = {};
  if (entry('cpu')) budgets.cpuFrameP95Ms = Number(entry('cpu'));
  if (entry('interval')) budgets.frameIntervalP95Ms = Number(entry('interval'));
  return {
    hardwareLabel: entry('hardware'),
    sampleFrames: Number(entry('frames')),
    suite: entry('suite') === 'hud-v1' ? 'hud-v1' : 'collections-v1',
    order: entry('order') === 'reverse' ? 'reverse' : 'forward',
    profile: data.has('profile'),
    budgets,
  };
}

type Run = (overrides?: Omit<Partial<BenchmarkOptions>, 'signal'>) => Promise<BenchmarkReport>;
export type Harness = { ludicPerformance: { run: Run; readonly report: BenchmarkReport | undefined } };

/** Runs the workloads and offers their report. */
export function PerformanceLab() {
  const form = useRef<HTMLFormElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const active = useRef<AbortController>(undefined);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('Ready. Keep this tab visible while acquiring results.');
  const [report, setReport] = useState<BenchmarkReport>();
  const [download, setDownload] = useState<{ href: string; name: string }>();

  const run: Run = useCallback(async (overrides = {}) => {
    if (active.current) throw new Error('A benchmark is already running');
    const lifetime = (active.current = new AbortController());
    pauseDocs();
    setRunning(true);
    setReport(undefined);
    setDownload(undefined);
    const hidden = () => {
      if (document.visibilityState !== 'visible')
        lifetime.abort(new Error('Tab became hidden; repeat with the tab visible'));
    };
    document.addEventListener('visibilitychange', hidden);
    try {
      const { runBenchmark } = await import('../../performance/runner.ts');
      const measured = await runBenchmark(present(canvas.current, 'performance canvas'), {
        ...readOptions(present(form.current, 'performance options')),
        ...overrides,
        signal: lifetime.signal,
        onProgress: setStatus,
      });
      const json = JSON.stringify(measured, null, 2);
      setReport(measured);
      setDownload({
        href: URL.createObjectURL(new Blob([json + '\n'], { type: 'application/json' })),
        name: `ludic-canvas-performance-${Date.now()}.json`,
      });
      setStatus(
        `Complete: ${measured.results.length} workloads and ${measured.lifecycle.length} teardown cycles. Qualification: microbenchmark only.`,
      );
      return measured;
    } catch (error) {
      // Fetch may reject with a generic AbortError instead of the visibility
      // or stop reason supplied by the benchmark controller.
      const reason: unknown = lifetime.signal.aborted ? (lifetime.signal.reason ?? error) : error;
      setStatus(
        `Incomplete: ${reason instanceof Error ? reason.message : String(reason)}. No completed report was produced.`,
      );
      throw reason;
    } finally {
      document.removeEventListener('visibilitychange', hidden);
      active.current = undefined;
      resumeDocs();
      setRunning(false);
    }
  }, []);

  useEffect(() => () => active.current?.abort(new Error('Page closed')), []);
  useEffect(() => download && (() => URL.revokeObjectURL(download.href)), [download]);
  useEffect(() => {
    // The same entry point serves interactive acquisition and the CI structural smoke test.
    Object.assign(window, { ludicPerformance: { run, report } } satisfies Harness);
  }, [run, report]);

  return (
    <>
      <form
        ref={form}
        id="performance-options"
        onSubmit={(event) => {
          event.preventDefault();
          // run() reports its own failure in the status line.
          run().catch(() => {});
        }}
      >
        <label>
          <span>Workload suite</span>
          <select name="suite" defaultValue="collections-v1">
            <option value="hud-v1">Original HUD baseline / v1</option>
            <option value="collections-v1">Virtual collections / v1</option>
          </select>
        </label>
        <label>
          <span>Workload order</span>
          <select name="order">
            <option value="forward">Forward</option>
            <option value="reverse">Reverse</option>
          </select>
        </label>
        <label className="profile-option">
          <input name="profile" type="checkbox" />
          <span>Include frame-stage profiles (adds overhead)</span>
        </label>
        <label>
          <span>Hardware model (operator supplied)</span>
          <input name="hardware" placeholder="e.g. iPhone model / desktop GPU" maxLength={160} />
        </label>
        <label>
          <span>Samples per workload</span>
          <input name="frames" type="number" defaultValue="120" min="2" max="3600" required />
        </label>
        <label>
          <span>CPU frame p95 budget (ms)</span>
          <input name="cpu" type="number" min="0.001" step="any" placeholder="Optional" />
        </label>
        <label>
          <span>Frame interval p95 budget (ms)</span>
          <input name="interval" type="number" min="0.001" step="any" placeholder="Optional" />
        </label>
        <button id="performance-start" type="submit" disabled={running}>
          Run workloads
        </button>
        <button
          id="performance-stop"
          type="button"
          disabled={!running}
          onClick={() => active.current?.abort(new Error('Stopped by operator'))}
        >
          Stop
        </button>
      </form>

      <output id="performance-status" data-island="" aria-live="polite">
        {status}
      </output>

      <div className="performance-stage" data-island="">
        <canvas ref={canvas} id="performance-canvas" aria-label="Performance workload preview" />
      </div>

      <div id="performance-results" aria-label="Measurement summaries">
        {report && <Summary report={report} />}
      </div>
      <a id="performance-download" href={download?.href} download={download?.name} hidden={!download}>
        Download JSON evidence
      </a>

      <details>
        <summary>Raw report</summary>
        <pre id="performance-json" data-island="" tabIndex={0}>
          {report && JSON.stringify(report, null, 2)}
        </pre>
      </details>
    </>
  );
}
