import { useState } from 'react';
import { Button, Dialog, ScrollArea, Slider, Switch, Text, TextInput, View } from 'ludic-canvas';

// What both fixtures show. Destroying the first root must leave the second as it was.
export const state = { name: '', count: 0, scroll: 0, sibling: 0 };
const action = { height: 44, padding: 10, background: '#304567', flexShrink: 0 } as const;

export function First() {
  const [count, setCount] = useState(0);
  const [sound, setSound] = useState(false);
  const [volume, setVolume] = useState(40);
  const [name, setName] = useState('');
  const [open, setOpen] = useState(false);
  Object.assign(state, { count, name });
  return (
    <View style={{ width: '100%', height: '100%', padding: 12, gap: 8, background: '#18263c' }}>
      <View role="heading" level={2}>
        <Text>Camp settings</Text>
      </View>
      <Button label={`Add supplies, ${count} packed`} onPress={() => setCount(count + 1)} style={action}>
        <Text>Add supplies</Text>
      </Button>
      <Switch label="Sound" checked={sound} onCheckedChange={setSound} style={action} />
      <Slider label="Volume" value={volume} min={0} max={100} step={10} onValueChange={setVolume} style={action}>
        {() => <Text>Volume {volume}</Text>}
      </Slider>
      <TextInput label="Camp name" value={name} onValueChange={setName} style={{ ...action, background: '#263d5f' }} />
      <Button label="Open map" onPress={() => setOpen(true)} style={action}>
        <Text>Open map</Text>
      </Button>
      <ScrollArea
        label="Journal"
        onScroll={(event) => (state.scroll = event.offset)}
        style={{ flex: 1, background: '#0e1828' }}
      >
        {Array.from({ length: 30 }, (_, i) => (
          <View key={i} style={{ height: 40, flexShrink: 0, padding: 8 }}>
            <Text>Entry {i + 1}</Text>
          </View>
        ))}
      </ScrollArea>
      <Dialog
        label="Trail map"
        open={open}
        onOpenChange={setOpen}
        style={{ background: '#112033', padding: 20, gap: 12 }}
      >
        <Button label="Close map" onPress={() => setOpen(false)} style={action}>
          <Text>Close map</Text>
        </Button>
      </Dialog>
    </View>
  );
}
export function Second({ onBreakCamp }: { onBreakCamp?: () => void }) {
  const [count, setCount] = useState(0);
  state.sibling = count;
  return (
    <View style={{ width: '100%', height: '100%', padding: 12, gap: 8, background: '#2b1f3c' }}>
      <Button label={`Signal base, ${count} sent`} onPress={() => setCount(count + 1)} style={action}>
        <Text>Signal base</Text>
      </Button>
      {onBreakCamp && (
        <Button label="Break camp soon" onPress={onBreakCamp} style={action}>
          <Text>Break camp soon</Text>
        </Button>
      )}
    </View>
  );
}
