import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, platform, release } from 'node:os';
import { chromium, type Page } from '@playwright/test';
import { buildPage } from './build.ts';
import { match } from './frames.ts';
import type { Mode } from './page.ts';

const files = await buildPage();
const server = createServer((req, res) => {
  const [, policy, ...parts] = (req.url ?? '').split('/');
  const name = parts.join('/') || 'index.html';
  const body = files.get(name);
  if (!body) return res.writeHead(404).end();
  if (policy?.startsWith('isolated')) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  if (policy?.endsWith('csp')) res.setHeader('Content-Security-Policy', "worker-src 'none'");
  res.setHeader('Content-Type', name.endsWith('.html') ? 'text/html' : 'text/javascript');
  return res.end(body);
});

async function record(page: Page, mode: Mode) {
  const session = await page.context().newCDPSession(page);
  const images: { at: number; data: string }[] = [];
  let missingTime = 0,
    ackErrors = 0;
  const acks: Promise<unknown>[] = [];
  session.on('Page.screencastFrame', ({ metadata, data, sessionId }) => {
    acks.push(
      session.send('Page.screencastFrameAck', { sessionId }).catch(() => {
        ackErrors++;
      }),
    );
    if (metadata.timestamp === undefined) missingTime++;
    else images.push({ at: metadata.timestamp * 1000, data });
  });
  await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await page.waitForTimeout(100);
  const raw = await page.evaluate((mode) => window.presentation.run(mode), mode);
  await session.send('Page.stopScreencast');
  await Promise.all(acks);
  const poses = await page.evaluate(
    (data) => window.presentation.read(data),
    images.map((i) => i.data),
  );
  const pictures = images
    .map(({ at }, i) => ({ at, pose: poses[i] ?? null }))
    .filter((p) => p.at >= raw.start || p.pose !== null)
    .sort((a, b) => a.at - b.at);
  const result = match(raw.submissions, pictures);
  const first = raw.submissions[0];
  const { delays, depth, lost, duplicates, orderErrors, unmatched, firstPresented } = result;
  const sorted = delays.toSorted((a, b) => a - b);
  const summary = {
    mode,
    isolated: raw.isolated,
    requested: raw.requested,
    effective: raw.effective,
    reason: raw.reason,
    submitted: raw.submissions.length,
    pictures: pictures.length,
    uniqueSeen: delays.length,
    firstSubmittedMs: first ? first.at - raw.start : null,
    firstPresentedMs: firstPresented === null ? null : firstPresented - raw.start,
    handoffMs: raw.handoffMs,
    postMs: raw.transfer.postMs ?? null,
    peakDepth: depth.length ? Math.max(...depth) : null,
    lost: lost.length,
    lossFraction: first ? lost.length / raw.submissions.length : null,
    duplicates,
    orderErrors,
    unmatched,
    missingTime,
    ackErrors,
    medianDelayMs: sorted[Math.floor(sorted.length * 0.5)] ?? null,
    p95DelayMs: sorted[Math.floor(sorted.length * 0.95)] ?? null,
    negativeDelays: delays.filter((d) => d < 0).length,
    gpuCompletion: 'unavailable',
  };
  return { summary, samples: { ...raw, pictures, depth, delays, lost } };
}

const modes: Mode[] = ['single', 'owned', 'application', 'control', 'csp', 'missing', 'post', 'loss'];
const cases = modes.flatMap((mode) => [false, true].map((isolated) => ({ mode, isolated })));
const viewport = { width: 300, height: 150 };
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const dirty = Boolean(git('status', '--porcelain'));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Missing server address');
  const runs = [],
    exclusions: string[] = [];
  for (let round = 0; round < 3; round++) {
    const offset = round * 5;
    for (const { mode, isolated } of [...cases.slice(offset), ...cases.slice(0, offset)]) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
      try {
        const policy = (isolated ? 'isolated' : 'plain') + (mode === 'csp' ? '-csp' : '');
        await page.goto(`http://127.0.0.1:${addr.port}/${policy}/`);
        const run = await record(page, mode);
        runs.push({ round, ...run });
        const s = run.summary;
        if (
          s.isolated !== isolated ||
          !s.uniqueSeen ||
          s.ackErrors ||
          s.missingTime ||
          (['owned', 'application', 'loss'].includes(mode) && s.handoffMs === null) ||
          (['owned', 'application'].includes(mode) && s.effective !== 'worker') ||
          (mode === 'loss' &&
            (s.effective !== 'worker then single' ||
              !s.reason?.startsWith('injected') ||
              !run.samples.submissions.some((frame) => frame.id < 512))) ||
          (['post', 'missing', 'csp'].includes(mode) && (s.effective !== 'single' || !s.reason?.startsWith('injected')))
        )
          exclusions.push(`Run ${runs.length}: check isolation, capture or injection; retained raw`);
      } finally {
        await page.close();
      }
    }
  }
  writeFileSync(
    process.argv[2] ?? 'presentation.json',
    JSON.stringify(
      {
        revision,
        dirty,
        recordedAt: new Date().toISOString(),
        environment: {
          chrome: browser.version(),
          headless: true,
          viewport,
          dpr: 1,
          node: process.version,
          cpu: cpus()[0]?.model,
          os: [platform(), release()],
        },
        clock:
          'Epoch ms: performance.timeOrigin + now vs CDP timestamp * 1000. Date.now minus performance epoch sampled before and after (clockOffsets) and at worker receipt (workerOffset). Wall clock quantization ~1 ms; CDP skew unknown; negative delays retained.',
        fallback: 'Injected or observed; no public cause API.',
        exclusions,
        runs,
      },
      null,
      2,
    ) + '\n',
  );
  if (exclusions.length) {
    console.error(exclusions);
    process.exitCode = 1;
  }
} finally {
  server.close();
  await browser.close();
}
