import { useEffect, useRef, useState } from 'react';
import { present } from '../../../src/present.ts';
import { docsShown } from '../../canvas/index.ts';
import type { Demo, Example } from '../../demo.tsx';
import { useReducedMotion } from './reduced-motion.ts';

const examples: [example: Example, title: string][] = [
  ['hud', 'Tactical HUD'],
  ['menu', 'Pause menu'],
  ['inventory', 'Inventory'],
];

/** The home page's live examples with their controls. */
export function DemoShell() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [demo, setDemo] = useState<Demo>();
  const [example, setExample] = useState<Example>('hud');
  const [status, setStatus] = useState('Loading the renderer…');
  const [stats, setStats] = useState('Initializing');
  const [reducedMotion, setReducedMotion] = useReducedMotion();

  useEffect(() => {
    const lifetime = new AbortController();
    const start = async () => {
      await docsShown();
      const { mountDemo } = await import('../../demo.tsx');
      if (lifetime.signal.aborted) return;
      const mounted = await mountDemo(present(canvas.current, 'demo canvas'), {
        signal: lifetime.signal,
        onFeedback: setStatus,
        onStats: setStats,
      });
      if (lifetime.signal.aborted) return;
      setDemo(mounted);
      setStatus('Try Boost shield, then explore the other examples.');
    };
    start().catch((error: unknown) => {
      if (lifetime.signal.aborted) return;
      setStatus(`This example could not start: ${String(error)}. The guides and API remain available.`);
      setStats('Renderer unavailable');
      console.error(error);
    });
    return () => lifetime.abort();
  }, []);
  useEffect(() => demo?.show(example), [demo, example]);
  useEffect(() => demo?.setReducedMotion(reducedMotion), [demo, reducedMotion]);

  return (
    <>
      <div className="demo-toolbar">
        <div role="group" aria-label="Example">
          {examples.map(([name, title]) => (
            <button
              key={name}
              className={name === example ? 'example-tab active' : 'example-tab'}
              data-example={name}
              aria-pressed={name === example}
              onClick={() => {
                setExample(name);
                if (demo) setStatus('Click the canvas or Tab into its controls.');
              }}
            >
              {title}
            </button>
          ))}
        </div>
        <span className="demo-indicator">
          <span className="status-dot" /> LIVE WEBGL
        </span>
      </div>
      <div className="canvas-wrap">
        <canvas ref={canvas} id="demo" aria-label="Interactive UI example" />
        <p id="demo-status" role="status">
          {status}
        </p>
      </div>
      <div className="demo-bottom">
        <span>React → Yoga → WebGL</span>
        <label>
          <input
            id="motion"
            type="checkbox"
            checked={reducedMotion}
            onChange={(event) => setReducedMotion(event.target.checked)}
          />{' '}
          <span>Reduce motion</span>
        </label>
        <span id="frame-stats">{stats}</span>
      </div>
    </>
  );
}
