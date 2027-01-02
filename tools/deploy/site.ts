// Deploys the documentation to Vercel production from this machine:
//
//   npm run docs:deploy               build, check and deploy the head of main
//   npm run docs:deploy -- --dry-run  the same, without uploading
//   npm run docs:deploy -- --prebuilt upload what the dry run built
//
// It uses the signed-in `gh` and Vercel CLIs and never reads their credentials. The release workflow
// runs the last two as separate steps, so that only the upload has the Vercel token.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { errorMessage, get, isArray, parseJson } from '../lib/json.ts';

const site = 'https://libraries.ludic-canvas.victorqueiroz.dev';
const vercel = ['--yes', 'vercel@69.12.0'];
const pages = ['index', 'guide/index', 'api/index', 'play/index', 'performance/index'];

export interface Checkout {
  head: string;
  main: string;
  /** `git status --porcelain`. */
  changes: string;
}
/** Only the exact head of main may become the site, so the deployed revision is always a public commit. */
export function checkCheckout({ head, main, changes }: Checkout) {
  if (changes) throw new Error(`Commit or remove these changes first:\n${changes}`);
  if (head !== main) throw new Error(`Check out the head of main first: this is ${head}, main is ${main}`);
}

/** The required checks of the commit, from GitHub's check runs. The newest run of each name counts. */
export function checkRuns(response: unknown, names: readonly string[]) {
  const runs = get(response, 'check_runs');
  if (!isArray(runs)) throw new Error('GitHub returned no check runs');
  for (const name of names) {
    const [newest] = runs
      .filter((run) => get(run, 'name') === name)
      .sort((a, b) => Number(get(b, 'id')) - Number(get(a, 'id')));
    const state = get(newest, 'conclusion') ?? get(newest, 'status') ?? 'missing';
    if (state !== 'success') throw new Error(`The check "${name}" is ${String(state)} for this commit`);
  }
}

/** The built site must carry the security headers and every main page. */
export function checkOutput(config: string, exists: (page: string) => boolean) {
  const routes = get(parseJson(config), 'routes');
  const headers = isArray(routes) && routes.some((route) => get(route, 'headers', 'Content-Security-Policy'));
  if (!headers) throw new Error('The security headers are missing from the build');
  for (const page of pages) if (!exists(page)) throw new Error(`${page}.html is missing from the build`);
}

const read = (command: string, args: string[]) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const show = (command: string, args: string[]) => {
  execFileSync(command, args, { stdio: 'inherit' });
};

/** Reads main from GitHub each time: it can move while the site builds. */
function checkedOut() {
  show('git', ['fetch', '--quiet', 'origin', 'main']);
  const head = read('git', ['rev-parse', 'HEAD']);
  checkCheckout({
    head,
    main: read('git', ['rev-parse', 'origin/main']),
    changes: read('git', ['status', '--porcelain']),
  });
  return head;
}

/** CI passes the variables in; its token may not read them. */
const variable = (name: string) => process.env[name] || read('gh', ['variable', 'get', name]);

function deploy({ dryRun, prebuilt }: { dryRun: boolean; prebuilt: boolean }) {
  const head = checkedOut();
  const runs = read('gh', ['api', `repos/{owner}/{repo}/commits/${head}/check-runs?per_page=100`]);
  checkRuns(parseJson(runs), ['checks / browser']);

  // The same identifiers `vercel link` writes. They are not secrets.
  const project = {
    projectId: variable('VERCEL_PROJECT_ID'),
    orgId: variable('VERCEL_ORG_ID'),
  };
  mkdirSync('.vercel', { recursive: true });
  writeFileSync('.vercel/project.json', JSON.stringify({ ...project, settings: { framework: 'vite' } }));

  // Runs the install and build commands in vercel.json and applies its headers.
  if (!prebuilt) show('npx', [...vercel, 'build', '--prod', '--yes']);
  checkOutput(readFileSync('.vercel/output/config.json', 'utf8'), (page) =>
    existsSync(`.vercel/output/static/${page}.html`),
  );
  // The build can rewrite a tracked file, and main can have moved past this commit meanwhile.
  if (checkedOut() !== head) throw new Error(`The checkout moved away from ${head} during the build`);
  if (dryRun) {
    console.log(`Ready to deploy ${head}. Nothing was uploaded.`);
    return;
  }
  // Uploads the finished files. Vercel builds nothing.
  const url = read('npx', [...vercel, 'deploy', '--prebuilt', '--prod', '--yes', '--meta', `githubCommitSha=${head}`]);
  console.log(`Deployed ${head}\n${url}\n${site}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: { 'dry-run': { type: 'boolean', default: false }, prebuilt: { type: 'boolean', default: false } },
  });
  try {
    deploy({ dryRun: values['dry-run'], prebuilt: values.prebuilt });
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
