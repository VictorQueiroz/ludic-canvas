import { Code } from '../code.tsx';

export function Controls() {
  return (
    <>
      <p>
        The <a href="/components/">shared controlled components</a> provide common interaction mechanics without a
        visual theme. Use Dialog for pause menus, confirmations and inventory inspectors. The topmost dialog restricts
        this root's hotkeys, Tab order and spatial navigation, focuses its first control, and restores each scope's
        trigger when it closes. Your game separately controls simulation and its own global input bindings.
      </p>
      <Code title="Modal focus scope">{`<Dialog label="Pause menu" open={paused} onOpenChange={setPaused}
  style={{ position: 'absolute', top: 0, left: 0,
  right: 0, bottom: 0, padding: 24, background: '#000000bb' }}>
  <Text style={{ fontSize: 28 }}>Paused</Text>
  <Button id="resume" label="Resume game" onPress={resume}>
    <Text>Resume game</Text>
  </Button>
</Dialog>`}</Code>

      <p>
        Map controller edges to actions; poll the gamepad in the application loop, apply a dead zone and repeat delay,
        then call:
      </p>
      <Code lang="typescript" title="Controller adapter actions">{`ui.navigate('down'); // up, down, left or right
ui.activateFocused();
ui.focus('resume');`}</Code>

      <p>
        Slider handles pointer capture/cancellation, step snapping, range clamping and keyboard adjustment. The
        application owns its value and draws the track/thumb through a render function. For custom drag controls,
        pointer events bubble in CSS pixels; local coordinates use the node's unscaled layout space. Clear drag state on{' '}
        <code>onPointerCancel</code>. <code>preventDefault()</code> disables built-in press/touch scrolling;{' '}
        <code>stopPropagation()</code> stops ancestor callbacks.
      </p>
      <Code title="A controlled slider">{`function Volume({ value, onChange }: {
  value: number; onChange: (value: number) => void;
}) {
  return <Slider id="volume" label="Volume" value={value}
    onValueChange={onChange} step={0.05}
    valueText={Math.round(value * 100) + '%'}
    style={{ width: 240, height: 44, justifyContent: 'center' }}>
    {({ ratio }) => <View fill={ratio} fillColor="#a6e5cf"
      style={{ height: 6, background: '#243247' }} />}
  </Slider>;
}`}</Code>

      <p>
        For text entry, use controlled TextInput/TextArea inside a topmost panel or Dialog, or open an application-owned
        native DOM dialog. Keep the value in the game's React/store state. See{' '}
        <a href="#text-entry">the native editing contract</a>. This gives the browser responsibility for selection,
        copy/paste, mobile keyboards, IME and assistive technology. The library's mirror exposes interactive controls
        and announcements; static canvas text is not a complete accessible document. Provide a DOM alternative when the
        complete experience needs document semantics.
      </p>
    </>
  );
}
