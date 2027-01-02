// Records what a browser shows, one picture for each image it made.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type BrowserContextOptions, type Page } from '@playwright/test';
import { buildPage, serve } from '../serve.ts';

export interface Picture {
  time: number;
  url: string;
}
type Act = (page: Page) => Promise<void>;
interface Options {
  path: string;
  open: Act;
  act: Act;
  context?: BrowserContextOptions;
}

export async function recorder(browserName: string, html: string, viewport: { width: number; height: number }) {
  const engine = { chrome: chromium, chromium, webkit }[browserName];
  if (!engine) throw new Error('Expected chrome, chromium or webkit');
  const temporary = () => mkdtempSync(join(tmpdir(), 'ludic-record-'));
  const site = temporary();
  await buildPage(import.meta.dirname, site, [html]);
  const { origin, close } = await serve(site);
  const browser = await engine.launch(browserName === 'chrome' ? { channel: 'chrome' } : {});
  /** WebKit's pictures are read in another browser. */
  const reader = await (browserName === 'webkit' ? await chromium.launch() : browser).newPage({ viewport });
  await reader.goto('about:blank');

  async function visit({ path, open, context = {} }: Options, more: BrowserContextOptions = {}) {
    const page = await browser.newPage({ viewport, ...context, ...more });
    page.on('pageerror', (error) => console.error(error));
    await page.goto(`${origin}/${path}`);
    await open(page);
    return page;
  }
  async function screencast(options: Options): Promise<Picture[]> {
    const page = await visit(options);
    const session = await page.context().newCDPSession(page);
    const images: Picture[] = [];
    session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      images.push({ time: (metadata.timestamp ?? 0) * 1000, url: `data:image/jpeg;base64,${data}` });
      session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await session.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
    await page.waitForTimeout(100);
    await options.act(page);
    await session.send('Page.stopScreencast');
    await page.close();
    return images;
  }
  /** Playwright's own video of WebKit has 25 images a second. */
  async function video(options: Options): Promise<Picture[]> {
    const page = await visit(options, { recordVideo: { dir: temporary(), size: viewport } });
    await options.act(page);
    await page.close();
    const path = await page.video()?.path();
    if (!path) throw new Error('No video');
    return reader.evaluate(
      async (data) => {
        const player = document.createElement('video');
        player.muted = true;
        player.src = URL.createObjectURL(await (await fetch(data)).blob());
        await new Promise((done) => (player.onloadeddata = done));
        const canvas = document.createElement('canvas');
        canvas.width = player.videoWidth;
        canvas.height = player.videoHeight;
        const found = [];
        for (let time = 0.02; time < player.duration; time += 0.04) {
          player.currentTime = time;
          await new Promise((done) => (player.onseeked = done));
          canvas.getContext('2d')?.drawImage(player, 0, 0);
          found.push({ time: time * 1000, url: canvas.toDataURL('image/png') });
        }
        return found;
      },
      `data:video/webm;base64,${readFileSync(path).toString('base64')}`,
    );
  }
  return {
    version: `${browserName} ${browser.version()}`,
    reader,
    record: browserName === 'webkit' ? video : screencast,
    async close() {
      await reader.context().browser()?.close();
      await browser.close();
      close();
    },
  };
}
export const round = (value: number) => Number(value.toFixed(2));
export const quantile = (values: number[], q: number) =>
  round(values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? NaN);
