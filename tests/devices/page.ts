// Serves the device fixture to a browser that no automation drives. The page reports its
// state ten times a second or more, and collects commands for what a person would not do.
import { createServer } from 'vite';
import {
  array,
  boolean,
  errorMessage,
  expectShape,
  number,
  object,
  parseJson,
  record,
  string,
} from '../../tools/lib/json.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const isState = object({
  name: string,
  count: number,
  sibling: number,
  scroll: number,
  focus: string,
  value: string,
  selection: array(number),
  frontmost: boolean,
  nodes: number,
  frames: number,
  renderer: string,
  userAgent: string,
  viewport: array(number),
  boxes: record(array(number)),
  /** The first, the middle and the longest time of each way to draw a field. */
  costs: record(array(number)),
  events: array(object({ type: string })),
  errors: array(string),
});
export type State = ReturnType<typeof readState>;
const readState = (text: string) => expectShape(parseJson(text), isState, 'page report');

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function servePage() {
  let state: State | undefined;
  let reported = 0;
  const commands: [string, string][] = [];
  const server = await createServer({
    configFile: 'vite.browser.config.ts',
    logLevel: 'error',
    plugins: [
      {
        name: 'device-page',
        configureServer({ middlewares }) {
          middlewares.use('/device', (request, response) => {
            let body = '';
            request.on('data', (part) => (body += String(part)));
            request.on('end', () => {
              state = readState(body);
              reported = Date.now();
              response.end(JSON.stringify(commands.splice(0)));
            });
          });
        },
      },
    ],
  });
  await server.listen();
  /** The newest report that left the page after this call, so it includes everything done before it. */
  const read = async (timeout = 20_000) => {
    const after = Date.now() + 120;
    const limit = after + timeout;
    while (!state || reported < after) {
      if (Date.now() > limit) throw new Error(`The page has not reported for ${Date.now() - reported} ms`);
      await wait(25);
    }
    return state;
  };
  return {
    url: 'http://127.0.0.1:6173/tests/devices/fixture/?report',
    started: () => state !== undefined,
    send: (command: string, argument = '') => commands.push([command, argument]),
    read,
    async clear() {
      commands.push(['clear', '']);
      await this.until(({ events }) => events.length === 0);
    },
    /** Waits for a state, and returns the last one either way: the check that follows reports it. */
    async until(wanted: (state: State) => boolean, timeout = 5000) {
      const limit = Date.now() + timeout;
      let latest = await read();
      while (!wanted(latest) && Date.now() < limit) latest = await read();
      return latest;
    },
    close: () => server.close(),
  };
}

/** Records what was observed, and fails the run if an expectation does not hold. */
export function createReport(output: string) {
  mkdirSync(output, { recursive: true });
  const checks: { name: string; passed: boolean; observed: unknown }[] = [];
  const environment: Record<string, unknown> = {};
  return {
    environment,
    check(name: string, passed: boolean, observed: unknown) {
      checks.push({ name, passed, observed });
      console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(observed)}`);
    },
    async run(work: () => Promise<void>) {
      try {
        await work();
      } catch (error) {
        this.check('the run finishes', false, errorMessage(error));
      }
      writeFileSync(join(output, 'report.json'), JSON.stringify({ environment, checks }, null, 2) + '\n');
      const failed = checks.filter(({ passed }) => !passed);
      console.log(`${checks.length - failed.length} of ${checks.length} checks passed`);
      return failed.length === 0 && checks.length > 0;
    },
  };
}
