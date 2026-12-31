#!/usr/bin/env node
// Runs a CI gate unchanged and records its result for the pull request's report.
//
//   node tools/ci/gate.ts "Formatting" -- npm run format:check
//   node tools/ci/gate.ts --script check    each command of that npm script, as its own gate
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { get, parseJson } from '../lib/json.ts';
import { ctests, facts } from './facts.ts';

const slug = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-');

function run(name: string, command: string, args: string[], shell: boolean): Promise<number> {
  const start = performance.now();
  return new Promise((done) => {
    const child = spawn(command, args, { shell, stdio: ['inherit', 'pipe', 'pipe'] });
    let output = '';
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      mkdirSync('build/ci', { recursive: true });
      writeFileSync(
        `build/ci/gate-${slug(name)}.json`,
        JSON.stringify({
          name,
          passed: code === 0,
          seconds: (performance.now() - start) / 1000,
          facts: facts(output),
          ctests: ctests(output),
        }),
      );
      done(code);
    };
    for (const [from, to] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const)
      from.on('data', (data: Buffer) => {
        output += data.toString();
        to.write(data);
      });
    child.on('error', (error) => {
      console.error(error);
      finish(1);
    });
    child.on('close', (code) => finish(code ?? 1));
  });
}

const [first, second, ...rest] = process.argv.slice(2);
if (first === '--script' && second && !rest.length) {
  const script = get(parseJson(readFileSync('package.json', 'utf8')), 'scripts', second);
  if (typeof script !== 'string') throw new Error(`package.json has no ${second} script`);
  // Stops at the first failure, as the script itself does.
  for (const command of script.split(' && ')) {
    console.log(`\n> ${command}`);
    process.exitCode = await run(command.replace(/^npm (run )?/, ''), command, [], true);
    if (process.exitCode) break;
  }
} else if (first && second === '--' && rest[0]) {
  // Windows starts npm from a script, which only a shell can run. No argument here needs quoting.
  const npm = process.platform === 'win32' && rest[0] === 'npm';
  process.exitCode = npm ? await run(first, rest.join(' '), [], true) : await run(first, rest[0], rest.slice(1), false);
} else throw new Error('Expected a gate name and a command, or --script and an npm script');
