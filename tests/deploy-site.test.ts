import { expect, it } from 'vitest';
import { checkCheckout, checkOutput, checkRuns } from '../tools/deploy/site.ts';

const required = ['checks / browser'];

it('deploys only a clean checkout of the head of main', () => {
  expect(() => checkCheckout({ head: 'a', main: 'a', changes: '' })).not.toThrow();
  expect(() => checkCheckout({ head: 'a', main: 'b', changes: '' })).toThrow('this is a, main is b');
  expect(() => checkCheckout({ head: 'a', main: 'a', changes: ' M docs/index.html' })).toThrow('docs/index.html');
});

it('requires the newest run of each required check to have passed', () => {
  const run = (id: number, conclusion: string | null, name = 'checks / browser') => ({
    id,
    name,
    conclusion,
    status: conclusion ? 'completed' : 'in_progress',
  });
  expect(() => checkRuns({ check_runs: [run(1, 'failure'), run(2, 'success')] }, required)).not.toThrow();
  expect(() => checkRuns({ check_runs: [run(2, 'failure'), run(1, 'success')] }, required)).toThrow('is failure');
  expect(() => checkRuns({ check_runs: [run(1, null)] }, required)).toThrow('is in_progress');
  expect(() => checkRuns({ check_runs: [run(1, 'success', 'browser')] }, required)).toThrow('is missing');
  expect(() => checkRuns({ message: 'Not Found' }, required)).toThrow('no check runs');
});

it('refuses a build without its security headers or a main page', () => {
  const config = JSON.stringify({
    routes: [{ src: '/(.*)', headers: { 'Content-Security-Policy': "default-src 'self'" } }],
  });
  expect(() => checkOutput(config, () => true)).not.toThrow();
  expect(() => checkOutput('{"routes":[]}', () => true)).toThrow('security headers');
  expect(() => checkOutput(config, (page) => page !== 'api/index')).toThrow('api/index.html');
});
