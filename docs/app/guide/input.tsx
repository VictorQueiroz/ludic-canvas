import { Code } from '../code.tsx';
export function Input() {
  return (
    <>
      <p>
        Use <code>onPress</code>, <code>onHover</code>, <code>hoverStyle</code>, <code>pressStyle</code>,{' '}
        <code>disabled</code> and <code>hotkey</code> on primitives. Hover, press and focus blend on the frame clock.
        The platform animation scale adjusts their duration; zero scale or reduced motion applies the new state
        immediately. Solid background and border colors blend over the transitioning base, with press taking precedence
        over hover. Give every pressable a meaningful <code>label</code>; descendant text supplies a fallback. Pointer
        input, vertical wheel scrolling and touch drags are supported. Canvas hotkeys activate only while that canvas or
        one of its text fields has focus, so roots do not steal each other's keys.
      </p>
      <p>
        Use <code>{'<View role="heading" level={2}>'}</code> for a heading (levels 1–6) or{' '}
        <code>{'<View role="link" href="/guide/">'}</code> for a link. Supply a label or child Text. Links accept
        relative URLs, HTTP and HTTPS. A primary click or Enter calls <code>onPress</code> once; call{' '}
        <code>event?.preventDefault()</code> there to cancel navigation. Space does not activate links. Modified and
        middle clicks open the link as the browser does. The canvas has no anchor element, so a link has no context menu
        or address preview. Native hosts receive the destination and level; applications handle native navigation.
      </p>
      <p>
        The canvas is one Tab stop of the page. Tab moves through its painted controls in paint order and leaves after
        the last one; Enter and Space activate the focused control, and focus is drawn in the canvas. Canvas focus
        itself enables scoped hotkeys.
      </p>
      <p>
        <strong>Screen readers cannot see what the canvas draws.</strong> The browser build creates no elements for
        controls, groups or text, and <code>announce</code> has no effect there. Accessibility support is planned as
        separate work; until then, provide a DOM interface where it is needed. Only the text field that has the focus
        has an element, described in <a href="#text-entry">Text entry</a>. Modal focus scopes and controller action
        methods are described in <a href="#controls">Controls, modals & controllers</a>.
      </p>
      <p>
        Automated tests can ask a canvas what it painted. The array holds each control's role, label, state and box in
        the canvas's CSS pixels, and a <code>focus()</code> function. Nothing is collected until the event arrives.
      </p>
      <Code>{`const controls = [];
canvas.dispatchEvent(new CustomEvent('ludic-controls', { detail: controls }));
const play = controls.find(({ role, label }) => role === 'button' && label === 'Play');`}</Code>
      <p>A control's position plus the canvas's position is where to click.</p>
      <p>
        Browser roots follow live changes to <code>prefers-reduced-motion</code>. Portable hosts can supply the current
        preset and updates through <code>subscribeMotion</code>. A true reduction flag from either the host or
        application wins unless you explicitly override it with the <code>reducedMotion</code> root option or setter.{' '}
        <code>setReducedMotion(true)</code> disables enter transitions, tweens (except explicit{' '}
        <code>reducedMotion: 'keep'</code> overrides), hover interpolation, glow pulses, breathing and marching-line
        motion. <code>setTextScale()</code> changes both text measurement and drawing.
      </p>
      <p>
        Pass a <code>motion</code> preset at creation or replace it with{' '}
        <code>{'ui.setMotion({ ...defaultPlatformMotion, animationScale: 2 })'}</code>. This doubles new transition
        durations on this root only. Positive scale changes do not retime active property transitions. Zero scale from
        either side disables motion on the next frame, even with an explicit override. Timing curve and spring fields
        describe the platform preset; numeric transitions keep their own easing. Manual frame loops must still call{' '}
        <code>frame()</code>.
      </p>
    </>
  );
}
