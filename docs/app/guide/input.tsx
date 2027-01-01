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
        one of its mirrored controls has focus, so roots do not steal each other's keys.
      </p>
      <p>
        Use <code>{'<View role="heading" level={2}>'}</code> for a heading (levels 1–6) or{' '}
        <code>{'<View role="link" href="/guide/">'}</code> for a link. Supply a label or child Text. Links accept
        relative URLs, HTTP and HTTPS. A primary click or Enter calls <code>onPress</code> once; call{' '}
        <code>event?.preventDefault()</code> there to cancel navigation. Space does not activate links. Modified clicks,
        middle clicks and context menus belong to the browser. Native hosts receive the destination and level;
        applications handle native navigation.
      </p>
      <p>
        Each ordinary painted pressable is mirrored by an invisible DOM button in paint order. Tab moves between buttons
        and Enter/Space activates them; focus is drawn in the canvas. Canvas focus itself enables scoped hotkeys. Set{' '}
        <code>announce</code> on Text to publish its changed content to a polite live region.
      </p>
      <p>
        This is a limited control mirror, not complete accessibility semantics. It does not expose all static canvas
        text as a document. Native text fields are described in <a href="#text-entry">Native text entry</a>. Modal focus
        scopes and controller action methods are described in <a href="#controls">Controls, modals & controllers</a>.
        Validate the complete interface with keyboard users and assistive technology. Provide a separate DOM interface
        where richer semantics are needed.
      </p>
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
