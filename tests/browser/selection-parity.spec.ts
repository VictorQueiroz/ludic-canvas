import { expect, test, type Page } from '@playwright/test';
import { present } from '../../src/present.ts';

const content = 'alpha beta gamma delta';
type Box = { x: number; y: number; width: number; height: number };
const mid = (box: Box) => box.y + box.height / 2;

async function words(page: Page, side: 'dom' | 'canvas') {
  if (side === 'dom') {
    await page.setContent('<p style="font: 22px monospace">' + content + '</p>');
    return page.evaluate(() => {
      const text = document.querySelector('p')?.firstChild;
      if (!text) throw new Error('Missing text');
      return ['beta', 'gamma'].map((word) => {
        const range = document.createRange();
        const start = (text.textContent ?? '').indexOf(word);
        range.setStart(text, start);
        range.setEnd(text, start + word.length);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y, width, height };
      });
    });
  }
  await page.goto('/tests/browser/selection/');
  await page.waitForFunction(() => window.selectionDemo?.ready);
  await page.evaluate((text) => {
    const [root] = window.selectionDemo.roots;
    if (!root) throw new Error('Missing first root');
    window.renderParagraph(root, text, 22);
  }, content);
  await page.waitForFunction(() => window.paragraphReady);
  return page.evaluate((text) => {
    const node = window.paragraph;
    if (!node) throw new Error('Missing paragraph');
    const { cells, lines } = node.shape(node.box.w).selection;
    const rect = document.querySelector('#one')?.getBoundingClientRect();
    if (!rect) throw new Error('Missing #one');
    return ['beta', 'gamma'].map((word) => {
      const start = text.indexOf(word);
      const first = cells[start],
        last = cells[start + word.length - 1],
        line = lines[0];
      if (!first || !last || !line) throw new Error('Missing selection geometry');
      return {
        x: rect.x + node.abs.x + first.x0,
        y: rect.y + node.abs.y + line.y,
        width: last.x1 - first.x0,
        height: line.height,
      };
    });
  }, content);
}
const selected = (page: Page) => page.evaluate(() => getSelection()?.toString() ?? '');
const extend = 'a double click on the first word and a shift-click inside the second';
// The exact midpoint can round to either caret depending on font metrics.
const leading = 'a double click in the leading half of a space';
const trailing = 'a double click in the trailing half of a space';
const spaceClick = (fraction: number) => async (page: Page, beta: Box, gamma: Box) => {
  const edge = beta.x + beta.width;
  await page.mouse.dblclick(edge + (gamma.x - edge) * fraction, mid(beta));
};
const GESTURES: Record<string, (page: Page, beta: Box, gamma: Box) => Promise<void>> = {
  'a drag from the first word to the end of the second': async (page, beta, gamma) => {
    await page.mouse.move(beta.x + 1, mid(beta));
    await page.mouse.down();
    await page.mouse.move(gamma.x + gamma.width - 1, mid(gamma), { steps: 8 });
    await page.mouse.up();
  },
  'a drag from the spaces around the two words': async (page, beta, gamma) => {
    await page.mouse.move(beta.x - 1, mid(beta));
    await page.mouse.down();
    await page.mouse.move(gamma.x + gamma.width + 1, mid(gamma), { steps: 8 });
    await page.mouse.up();
  },
  'a drag backwards from the end of the second word': async (page, beta, gamma) => {
    await page.mouse.move(gamma.x + gamma.width - 1, mid(gamma));
    await page.mouse.down();
    await page.mouse.move(beta.x + 1, mid(beta), { steps: 8 });
    await page.mouse.up();
  },
  'a double click on the first word and a drag into the second': async (page, beta, gamma) => {
    await page.mouse.move(beta.x + beta.width / 2, mid(beta));
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.move(gamma.x + gamma.width / 2, mid(gamma), { steps: 8 });
    await page.mouse.up({ clickCount: 2 });
  },
  'a double click on the second word and a drag back into the first': async (page, beta, gamma) => {
    await page.mouse.move(gamma.x + gamma.width / 2, mid(gamma));
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.move(beta.x + beta.width / 2, mid(beta), { steps: 8 });
    await page.mouse.up({ clickCount: 2 });
  },
  [extend]: async (page, beta, gamma) => {
    await page.mouse.dblclick(beta.x + beta.width / 2, mid(beta));
    await page.keyboard.down('Shift');
    await page.mouse.click(gamma.x + gamma.width / 2, mid(gamma));
    await page.keyboard.up('Shift');
  },
  [leading]: spaceClick(0.25),
  [trailing]: spaceClick(0.75),
};
test.describe('selection against the same text in the document', () => {
  test.skip(({ isMobile }) => isMobile, 'Desktop mouse gestures');
  for (const [name, gesture] of Object.entries(GESTURES)) {
    test(name, async ({ page, browserName }) => {
      const [left, right] = await words(page, 'dom');
      await gesture(page, present(left, 'left'), present(right, 'right'));
      const expected = await selected(page);
      expect(expected).not.toBe('');
      const [beta, gamma] = await words(page, 'canvas');
      await gesture(page, present(beta, 'beta'), present(gamma, 'gamma'));
      // Gecko extends by character on Shift-click and may select a neighboring
      // word on a space. Keep the canvas contract for these two gestures.
      const canvasText =
        browserName === 'firefox' && name === extend
          ? 'beta gamma'
          : browserName === 'firefox' && (name === leading || name === trailing)
            ? ' '
            : expected;
      await expect.poll(() => selected(page)).toBe(canvasText);
    });
  }
  test('the highlight runs across the space between the words', async ({ page }) => {
    const [beta, gamma] = (await words(page, 'canvas')) as [Box, Box];
    const space = { x: (beta.x + beta.width + gamma.x) / 2, y: mid(beta) };
    const sample = async () => {
      const png = await page.screenshot({ clip: { x: space.x - 0.5, y: space.y - 0.5, width: 1, height: 1 } });
      return page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        const g = c.getContext('2d');
        if (!g) throw new Error('Missing 2d context');
        g.drawImage(image, 0, 0, 1, 1);
        return [...g.getImageData(0, 0, 1, 1).data];
      }, png.toString('base64'));
    };
    const before = await sample();
    await page.mouse.move(beta.x + 1, mid(beta));
    await page.mouse.down();
    await page.mouse.move(gamma.x + gamma.width - 1, mid(gamma), { steps: 8 });
    await page.mouse.up();
    expect(await selected(page)).toBe('beta gamma');
    // The selection colour (blue) fills the gap, as the document paints a selected space.
    await expect
      .poll(async () => {
        const after = await sample();
        return present(after[2], 'after entry') - present(after[0], 'after entry');
      })
      .toBeGreaterThan(present(before[2], 'before entry') - present(before[0], 'before entry') + 30);
  });
});
