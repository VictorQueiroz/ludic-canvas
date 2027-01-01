/** @import {} from './host-bridge.d.ts' */
const api = globalThis.__ludicNative;
const a = api.createSurface('Text', 200, 120);
const b = api.createSurface('Other', 200, 120);
/** @param {boolean} ok */
function check(ok) {
  if (!ok) throw new Error('Native text contract mismatch');
}
/** @param {() => void} callback */
function reject(callback) {
  try {
    callback();
  } catch {
    return;
  }
  throw new Error('Native text accepted invalid input');
}
check(api.textVersion === 2);
if (!api.shapeTextSpans) throw new Error('Missing native span shaping');
const paragraph = api.shapeTextSpans(
  a,
  'A🙂é abc def ghij',
  {
    font: 'Helvetica',
    size: 12,
    spans: [
      { start: 0, end: 2, size: 18, tracking: 0.1 },
      { start: 2, end: 4, font: 'Courier', size: 14 },
      { start: 4, end: 18, size: 16 },
    ],
  },
  58,
  0,
  true,
);
const offsets = api.textCarets(a, paragraph.id);
check(offsets[1] === offsets[2] && offsets[3] === offsets[4]);
check(paragraph.runs.some((part) => part.span === 1 && part.size === 14));
check(paragraph.runs.some((part) => part.span === 2 && part.line > 0));
check(api.textRange(a, paragraph.id, 0, 18).length > 1);
api.releaseText(a, paragraph.id);
reject(() => api.textCarets(a, paragraph.id));
// The host of the compositor has no caret of its own, and takes frames in another form.
const draws = api.compositorVersion !== 1;
if (draws) {
  api.textCaret(a, 5, 10, 1, 14);
  reject(() => api.textCaret(a, 1, 2));
  reject(() => api.textCaret(a, 5, 10, -1, 14));
  api.textCaret(a);
}
const style = { font: ['Helvetica'], size: 14, lineHeight: 1.5, tracking: 0.02 };
const text = 'A🙂 ';
const run = api.shapeText(a, text, style, Infinity, 0, true);
check(run.width > 0 && run.height === 21 && run.id > 0 && run.id < 0x1000000);
const carets = api.textCarets(a, run.id);
check(
  carets.length === text.length + 1 &&
    carets[0] === 0 &&
    carets[1] > 0 &&
    carets[2] === carets[1] &&
    carets[4] > carets[3],
);
const selection = api.textRange(a, run.id, 0, 1);
check(selection.length === 1 && selection[0][2] === carets[1] && selection[0][3] === 21);
check(api.textRange(a, run.id, 4, 4)[0][2] === 0);
reject(() => api.textCarets(b, run.id));
reject(() => api.shapeText(a, text, { ...style, size: 0 }, 10, 0, true));
reject(() => api.shapeText(a, text, { ...style, rich: true }, 10, 0, true));

const frame = new Float32Array(3 * 24);
frame.set([9, 1, 2, 2, 100, 40, 0, 0, 1, 0, 0, 1, 1]);
frame.set([8, run.id, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1], 24);
frame[48] = 11;
if (draws) {
  reject(() => api.submit(b, frame, [], 200, 120, 0, 2));
  api.submit(a, frame, [], 0, 0, 0, 2);
}
api.releaseText(a, run.id);
reject(() => api.textCarets(a, run.id));
const reuse = frame.slice(0, 24);
reuse[0] = 10;
if (draws) {
  api.submit(a, reuse, [], 200, 120, 0, 2);
  reject(() => api.submit(a, frame, [], 200, 120, 0, 2));
  reject(() => api.submit(a, reuse, [], 200, 120, 0, 2));
}
api.shapeText(b, 'pending', style, 100, 0, false);
api.destroySurface(a);
api.destroySurface(b);
reject(() => api.shapeText(b, text, style, 100, 0, true));
if (draws) reject(() => api.textCaret(b));
throw new Error('expected exit after text contract passed');
