import { useSyncExternalStore } from 'react';
import { ScrollArea, Text, View, createScrollHandle, withAnimation } from 'ludic-canvas/core';

export type Workload = 'telemetry' | 'scroll';

/** The same application for every placement. One step is one simulated input. */
export function createScene(workload: Workload) {
  let step = 0;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const handle = createScrollHandle();
  const cells = Array.from({ length: 240 }, (_, index) => index);
  const rows = Array.from({ length: 300 }, (_, index) => index);

  function Cell({ index }: { index: number }) {
    const value = useSyncExternalStore(subscribe, () => (index * 7919 + step * 31) % 9973);
    return (
      <View
        style={{
          width: 88,
          height: 30,
          padding: 5,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: '#33506b',
          background: value % 5 ? '#182536' : '#28405a',
        }}
      >
        <Text style={{ fontSize: 14, color: '#d5e6f5' }}>{`${index}: ${value}`}</Text>
      </View>
    );
  }
  function App() {
    return (
      <View style={{ width: '100%', height: '100%', padding: 12, background: '#0d141d' }}>
        {workload === 'telemetry' ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
            {cells.map((index) => (
              <Cell key={index} index={index} />
            ))}
          </View>
        ) : (
          <ScrollArea id="rows" label="Rows" scrollHandle={handle} style={{ flex: 1 }}>
            {rows.map((index) => (
              <View
                key={index}
                style={{ height: 40, flexShrink: 0, padding: 10, borderWidth: 1, borderColor: '#26394e' }}
              >
                <Text style={{ fontSize: 16, color: '#d5e6f5' }}>{`Row ${index}, a line of ordinary list text`}</Text>
              </View>
            ))}
          </ScrollArea>
        )}
      </View>
    );
  }
  return {
    App,
    advance() {
      step++;
      if (workload === 'scroll') handle.scrollTo((step * 7) % 8000);
      else
        withAnimation({ type: 'timing', duration: 0 }, () => {
          for (const listener of listeners) listener();
        });
    },
  };
}
