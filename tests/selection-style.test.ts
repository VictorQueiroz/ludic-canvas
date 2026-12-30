import { expect, test } from 'vitest';
import { selectionStyle } from '../src/browser/selection-style.ts';

test('desktop and unknown agents retain the existing palette, including non-touch Macs', () => {
  for (const userAgent of ['Macintosh', 'Linux', '']) {
    expect(selectionStyle(true, { userAgent, maxTouchPoints: 1 })).toEqual({ platform: 'desktop' });
  }
});
test('explicit platform and each color independently override device defaults', () => {
  const device = { userAgent: 'iPhone', maxTouchPoints: 5 };
  expect(selectionStyle(false, device)).toBe(false);
  expect(selectionStyle(undefined, device)).toEqual({
    platform: 'ios',
    handleColor: '#007aff',
    color: 'rgba(0,122,255,0.28)',
  });
  expect(selectionStyle({ platform: 'android', color: '#abc' }, device)).toEqual({
    platform: 'android',
    handleColor: '#1a73e8',
    color: '#abc',
  });
  expect(selectionStyle({ platform: 'desktop', handleColor: '#fff' }, device)).toEqual({
    platform: 'desktop',
    handleColor: '#fff',
  });
  expect(selectionStyle({ handleColor: '#abc' }, device)).toEqual({
    platform: 'ios',
    color: 'rgba(0,122,255,0.28)',
    handleColor: '#abc',
  });
});
