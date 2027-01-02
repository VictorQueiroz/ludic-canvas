// An application for the tests that act from outside, as a user or an accessibility tool does. It says what it
// hears. See tests/native/desktop-access.py.
import { useState } from 'react';
import {
  Button,
  createScrollHandle,
  ScrollArea,
  Slider,
  Switch,
  Tab,
  Text,
  TextArea,
  TextInput,
  View,
} from 'ludic-canvas';
import { createNativeUI } from 'ludic-canvas/native';

const rows = createScrollHandle();
let scrolled = 0;
rows.subscribe(() => {
  const { offset } = rows.getSnapshot();
  if (offset !== scrolled) console.log(`scrolled ${(scrolled = offset)}`);
});

function App() {
  const [text, setText] = useState('');
  const [notes, setNotes] = useState('');
  const [code, setCode] = useState('abcd');
  const [fixed, setFixed] = useState('ab');
  const [value, setValue] = useState(3);
  const [checked, setChecked] = useState(false);
  return (
    <View style={{ width: '100%', height: '100%', gap: 8, padding: 8 }}>
      <Button label="Press" style={{ height: 32, width: 120 }} onPress={() => console.log('pressed')}>
        <Text>Press</Text>
      </Button>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label="Off" disabled={!checked} style={{ height: 32, width: 120 }} onPress={() => console.log('never')}>
          <Text>Off</Text>
        </Button>
        <Tab label="Storm" value="storm" selected={checked} style={{ height: 32, width: 120 }} onSelect={() => {}}>
          <Text>Storm</Text>
        </Tab>
      </View>
      <Switch
        label="Wind"
        checked={checked}
        style={{ height: 32, width: 120 }}
        onCheckedChange={(next) => {
          console.log(`wind ${next}`);
          setChecked(next);
        }}
      >
        <Text>Wind</Text>
      </Switch>
      <Slider
        label="Level"
        min={0}
        max={10}
        step={1}
        value={value}
        style={{ height: 32, width: 200 }}
        onValueChange={(next) => {
          console.log(`level ${next}`);
          setValue(next);
        }}
      >
        {(state) => <Text>{`Level ${state.value}`}</Text>}
      </Slider>
      <TextInput
        label="Name"
        value={text}
        style={{ height: 40, width: 240 }}
        onValueChange={(next) => {
          console.log(`name ${next}`);
          setText(next);
        }}
        onSubmit={(last) => console.log(`sent ${last}`)}
      />
      <TextArea
        label="Notes"
        value={notes}
        maxLength={3}
        style={{ height: 80, width: 240 }}
        onValueChange={(next) => {
          console.log(`notes ${JSON.stringify(next)}`);
          setNotes(next);
        }}
      />
      <ScrollArea label="Rows" scrollHandle={rows} style={{ height: 120, width: 240 }}>
        {Array.from({ length: 40 }, (_, row) => (
          <Text key={row} style={{ height: 30, flexShrink: 0 }}>{`Row ${row}`}</Text>
        ))}
      </ScrollArea>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput
          label="Code"
          value={code}
          maxLength={3}
          style={{ height: 40, width: 240 }}
          onValueChange={(next) => {
            console.log(`code ${next}`);
            setCode(next);
          }}
        />
        <TextInput
          label="Fixed"
          value={fixed}
          maxLength={0}
          style={{ height: 40, width: 120 }}
          onValueChange={(next) => {
            console.log(`fixed ${JSON.stringify(next)}`);
            setFixed(next);
          }}
        />
      </View>
    </View>
  );
}

const ui = createNativeUI({ title: 'Ludic access', width: 400, height: 500 });
ui.render(<App />);
console.log('ready');
