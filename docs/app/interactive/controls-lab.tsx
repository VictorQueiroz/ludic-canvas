import { useEffect, useRef, useState } from 'react';
import { present } from '../../../src/present.ts';
import type { Lab, SkinName } from '../../components/lab.tsx';
import { useReducedMotion } from './reduced-motion.ts';

interface Options {
  disabled: boolean;
  largeText: boolean;
  reducedMotion: boolean;
}
interface PreviewProps extends Options {
  skin: SkinName;
  name: string;
  eyebrow: string;
  title: string;
}
function Preview({ skin, name, eyebrow, title, disabled, largeText, reducedMotion }: PreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lab, setLab] = useState<Lab>();
  const [loading, setLoading] = useState('Preparing the controls...');
  const [stats, setStats] = useState('Initializing renderer');
  useEffect(() => {
    const lifetime = new AbortController();
    const start = async () => {
      const { mountLab } = await import('../../components/lab.tsx');
      if (lifetime.signal.aborted) return;
      const options = { signal: lifetime.signal, onStats: setStats };
      const mounted = await mountLab(present(canvas.current, 'controls canvas'), skin, options);
      if (!lifetime.signal.aborted) setLab(mounted);
    };
    start().catch((error: unknown) => {
      if (lifetime.signal.aborted) return;
      setLoading(`Unable to load controls: ${String(error)}`);
      console.error(error);
    });
    return () => lifetime.abort();
  }, [skin]);
  useEffect(() => lab?.setDisabled(disabled), [lab, disabled]);
  useEffect(() => lab?.setTextScale(largeText ? 1.15 : 1), [lab, largeText]);
  useEffect(() => lab?.setReducedMotion(reducedMotion), [lab, reducedMotion]);
  return (
    <section className="control-preview" id={`lab-${skin}`} aria-label={`${name} component preview`}>
      <div className="control-preview-heading">
        <span className="eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      <div className="control-surface" data-island="">
        <canvas ref={canvas} id={`controls-${skin}`} aria-label={`${name} controls`} />
        {!lab && (
          <p className="control-loading" role="status">
            {loading}
          </p>
        )}
      </div>
      <p className="control-frame-stats" id={`stats-${skin}`}>
        {stats}
      </p>
    </section>
  );
}

/** One set of controls in two skins, and the options both share. */
export function ControlsLab() {
  const [disabled, setDisabled] = useState(false);
  const [largeText, setLargeText] = useState(false);
  const [reducedMotion, setReducedMotion] = useReducedMotion();
  const options = { disabled, largeText, reducedMotion };
  const toggles: [id: string, title: string, checked: boolean, change: (checked: boolean) => void][] = [
    ['controls-disabled', 'Disable controls', disabled, setDisabled],
    ['controls-text', 'Larger text', largeText, setLargeText],
    ['controls-motion', 'Reduce motion', reducedMotion, setReducedMotion],
  ];
  return (
    <>
      <div className="controls-toolbar" role="group" aria-label="Component preview options">
        {toggles.map(([id, title, checked, change]) => (
          <label key={id}>
            <input type="checkbox" id={id} checked={checked} onChange={(event) => change(event.target.checked)} />
            <span>{title}</span>
          </label>
        ))}
        <span>Try Tab, arrows, Home, End and Escape.</span>
      </div>
      <div className="controls-previews">
        <Preview
          skin="night"
          name="Night shift"
          eyebrow="01 / NIGHT SHIFT"
          title="Technical. Luminous. Direct."
          {...options}
        />
        <Preview
          skin="field"
          name="Field notes"
          eyebrow="02 / FIELD NOTES"
          title="Warm. Tactile. Deliberate."
          {...options}
        />
      </div>
    </>
  );
}
