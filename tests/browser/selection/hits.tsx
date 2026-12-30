import { View, Text, type UIRoot } from 'ludic-canvas';

Object.assign(window, {
  renderHits(root: UIRoot) {
    const style = { position: 'absolute', left: 0, top: 0, fontSize: 40 } as const;
    root.render(
      <View style={{ width: 400, height: 250 }}>
        <Text style={style} zIndex={2}>
          Front
        </Text>
        <Text style={style}>Behind</Text>
        <Text style={{ ...style, top: 100 }} onLayout={() => Object.assign(window, { hitsReady: true })}>
          W next
        </Text>
      </View>,
    );
  },
});
