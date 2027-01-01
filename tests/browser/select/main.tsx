import { useState } from 'react';
import { Button, ScrollArea, Select, Text, View, createUI } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

const errors: string[] = [];
const state = { planet: 'earth', changes: 0, focuses: 0, keep: false, show: (_: boolean) => {} };
const planets = [
  { value: 'mercury', label: 'Mercury' },
  { value: 'venus', label: 'Venus', disabled: true },
  { value: 'earth', label: 'Earth' },
  { value: 'mars', label: 'Mars' },
];
const look = { height: 44, width: 200, padding: 10, background: '#304567', flexShrink: 0 } as const;

function Form() {
  const [planet, setPlanet] = useState(state.planet);
  const [shown, show] = useState(true);
  state.show = show;
  return (
    <View style={{ width: '100%', height: '100%', padding: 20, gap: 12, background: '#18263c' }}>
      <Button label="Before" onPress={() => {}} style={look} />
      {shown && (
        <Select
          label="Planet"
          value={planet}
          options={planets}
          onFocus={() => state.focuses++}
          onValueChange={(value) => {
            state.changes++;
            if (state.keep) return;
            state.planet = value;
            setPlanet(value);
          }}
          style={look}
        >
          {(chosen) => <Text>{chosen?.label ?? 'None'}</Text>}
        </Select>
      )}
      <Select label="Closed" value="" options={planets} onValueChange={() => state.changes++} disabled style={look} />
      <Button label="After" onPress={() => {}} style={look} />
      <ScrollArea label="Rows" style={{ height: 60 }} />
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
  onError: (error) => errors.push(String(error)),
});
ui.render(<Form />);
const select = { ui, state, errors };
export type Harness = { select: typeof select };
Object.assign(window, { select } satisfies Harness);
