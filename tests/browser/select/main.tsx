import { useState } from 'react';
import { Button, ScrollArea, Select, Text, View, createScrollHandle, createUI } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const errors: string[] = [];
const state = {
  planet: 'earth',
  changes: 0,
  focuses: 0,
  keep: false,
  covers: 0,
  hovers: [] as boolean[],
  pointers: [] as string[],
  show: (_: boolean) => {},
  move: () => {},
  cover: () => {},
  turn: () => {},
};
const planets = [
  { value: 'mercury', label: 'Mercury' },
  { value: 'venus', label: 'Venus', disabled: true },
  { value: 'earth', label: 'Earth' },
  { value: 'mars', label: 'Mars' },
];
const look = { height: 44, width: 200, padding: 10, background: '#304567', flexShrink: 0 } as const;

const rows = createScrollHandle();

function Form() {
  const [planet, setPlanet] = useState(state.planet);
  const [shown, show] = useState(true);
  const [moved, move] = useState(false);
  const [covered, cover] = useState(false);
  const [turned, turn] = useState(false);
  Object.assign(state, { show, move: () => move(true), cover: () => cover(true), turn: () => turn(true) });
  return (
    <View style={{ width: '100%', height: '100%', padding: 20, gap: 12, background: '#18263c' }}>
      <Button label="Before" onPress={() => {}} style={look} />
      {shown && (
        <Select
          label="Planet"
          value={planet}
          options={planets}
          onFocus={() => state.focuses++}
          onPointerDown={() => state.pointers.push('down')}
          onPointerUp={() => state.pointers.push('up')}
          onPointerCancel={() => state.pointers.push('cancel')}
          onHover={(inside) => state.hovers.push(inside)}
          onValueChange={(value) => {
            state.changes++;
            if (state.keep) return;
            state.planet = value;
            setPlanet(value);
          }}
          transition={{ type: 'timing', duration: 3000, curve: 'linear' }}
          style={{ ...look, translateX: moved ? 80 : 0, rotate: turned ? Math.PI / 4 : 0 }}
        >
          {(chosen) => <Text>{chosen?.label ?? 'None'}</Text>}
        </Select>
      )}
      <Select label="Closed" value="" options={planets} onValueChange={() => state.changes++} disabled style={look} />
      <Button label="After" onPress={() => state.pointers.push('after')} style={look} />
      <ScrollArea label="Rows" scrollHandle={rows} style={{ height: 60, flexShrink: 0 }}>
        {location.search.includes('rows') &&
          ['First', 'Second', 'Third', 'Fourth'].map((label) => (
            <Select key={label} label={label} value="" options={planets} onValueChange={() => {}} style={look} />
          ))}
      </ScrollArea>
      {covered && (
        <Button
          label="Cover"
          onPress={() => state.covers++}
          style={{ position: 'absolute', left: 120, top: 60, width: 60, height: 80, background: '#904040' }}
        />
      )}
    </View>
  );
}
const canvas = present(document.querySelector('canvas'), 'canvas');
if (location.search.includes('shadow')) {
  const frame = present(canvas.parentElement, 'frame');
  const host = document.createElement('div');
  frame.before(host);
  host.attachShadow({ mode: 'open' }).append(frame);
}
const ui = await createUI({
  canvas,
  reducedMotion: false,
  scrollMode: location.search.includes('mode=auto') ? 'auto' : 'canvas',
  ...(location.search.includes('worker') && { compositor: { software: true } }),
  onError: (error) => errors.push(String(error)),
});
ui.render(<Form />);
const select = { ui, state, errors };
export type Harness = { select: typeof select };
Object.assign(window, { select } satisfies Harness);
