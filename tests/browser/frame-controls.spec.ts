import { control, expect, test } from '../controls.ts';

test('finds a control when its frame is replaced while it is asked', async ({ page }) => {
  await page.goto('about:blank');
  await page.evaluate(() => {
    let frames = 0;
    const place = () => {
      const frame = document.createElement('iframe');
      const last = ++frames === 3;
      document.querySelector('iframe')?.remove();
      document.body.append(frame);
      const inside = frame.contentDocument;
      const canvas = inside?.createElement('canvas');
      if (!inside || !canvas) throw new Error('The frame has no document');
      canvas.addEventListener('ludic-controls', (event) => {
        if (!(event instanceof CustomEvent) && !('detail' in event)) return;
        if (!last) place();
        else if (Array.isArray(event.detail))
          event.detail.push({ role: 'button', label: 'Start', x: 0, y: 0, width: 10, height: 10, focus: () => {} });
      });
      inside.body.append(canvas);
    };
    place();
  });
  await expect(control(page.frameLocator('iframe'), 'button', { name: 'Start' })).toBeAttached();
});
