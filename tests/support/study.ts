import { expect, type Page, type Worker } from '@playwright/test';
import { motionReport } from '../browser/graphics-report.ts';
import { present } from '../../src/present.ts';

export async function studyControls(page: Page, poses: Map<string, string>, worker?: Worker) {
  const surface = page.locator('#motion-study');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('Play motion')).toBeVisible();
  await surface.scrollIntoViewIfNeeded();
  const sample = () =>
    surface.evaluate((canvas: HTMLCanvasElement) => {
      const target = document.createElement('canvas');
      target.width = 160;
      target.height = 120;
      const ctx = target.getContext('2d');
      if (ctx === null) throw new Error('Missing 2d context');
      ctx.drawImage(canvas, 0, 0, 160, 120);
      const ink = ctx.getImageData(0, 0, 160, 120).data.filter((a, i) => i % 4 === 3 && a > 50).length;
      return { ink, pose: target.toDataURL() };
    });
  const pose = async () => (await sample()).pose;
  const frames = (count: number) =>
    page.evaluate(async (n) => {
      for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
    }, count);
  const idle = async () => {
    // Let the worker present its last in-flight frame before sampling.
    await frames(3);
    const before = await pose();
    await frames(10);
    expect(await pose()).toBe(before);
  };
  const press = async (name: string, after = name) => {
    await expect(button(name)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(button(after)).toBeFocused();
  };
  await expect.poll(async () => (await sample()).ink).toBeGreaterThan(100);
  await idle();
  const initial = await sample();
  const orbit = button('Orbit');
  for (let i = 0; i < 30 && (await orbit.evaluate((el) => el === document.activeElement)) === false; i++)
    await page.keyboard.press('Tab');
  const backToOrbit = async () => {
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Tab');
    await press('Orbit');
    await expect.poll(pose).toBe(initial.pose);
  };
  for (const mode of worker ? ['worker', 'recovered'] : ['local']) {
    if (mode === 'recovered') {
      const old = present(await surface.elementHandle(), 'transferred canvas');
      await present(worker, 'study worker').evaluate(() => self.postMessage({ type: 'lost' }));
      await expect.poll(() => old.evaluate((el) => el.isConnected)).toBe(false);
      await expect.poll(() => page.workers().includes(present(worker, 'study worker'))).toBe(false);
      await expect.poll(pose).toBe(initial.pose);
      await idle();
    }
    await expect(orbit).toBeFocused();
    const threaded = worker !== undefined && page.workers().includes(worker);
    expect(threaded).toBe(mode === 'worker');
    await motionReport(page, worker !== undefined, threaded);
    let previous = initial.pose;
    for (const name of ['Orbit', 'Wave', 'Knot']) {
      if (name !== 'Orbit') {
        await page.keyboard.press('Tab');
        await press(name);
        await expect.poll(pose).not.toBe(previous);
        if (name === 'Wave') await expect.poll(async () => (await sample()).ink).not.toBe(initial.ink);
        previous = await pose();
      }
      if (poses.has(name)) expect(previous, mode + ' ' + name).toBe(poses.get(name));
      else poses.set(name, previous);
    }
    expect(new Set(poses.values()).size).toBe(3);
    await page.keyboard.press('Tab');
    await press('Play motion', 'Pause motion');
    await expect.poll(pose).not.toBe(previous);
    await press('Pause motion', 'Play motion');
    await idle();
    await backToOrbit();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await frames(2);
    await press('Play motion', 'Pause motion');
    await expect.poll(async () => (await sample()).ink).not.toBe(initial.ink);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(button('Play motion')).toBeFocused();
    await idle();
    await backToOrbit();
  }
}
