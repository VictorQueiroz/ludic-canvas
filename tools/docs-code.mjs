import { hash } from 'node:crypto';
import { createHighlighter } from 'shiki';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/** @typedef {Awaited<ReturnType<typeof createCodeRenderer>>} CodeRenderer */

/** @type {Partial<Record<string, string>>} */
const labels = { tsx: 'TSX', typescript: 'TypeScript', json: 'JSON', html: 'HTML', bash: 'Shell' };
export const escapeHtml = (/** @type {string} */ source) =>
  source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** All grammar work happens in the documentation build, with no browser dependency. */
export async function createCodeRenderer() {
  const highlighter = await createHighlighter({
    themes: ['github-dark-default'],
    langs: Object.keys(labels),
    engine: createJavaScriptRegexEngine(),
  });
  /**
   * @param {string} source
   * @param {string} lang
   * @param {string} title
   * @param {string} id
   */
  function render(source, lang, title, id) {
    const name = title || (labels[lang] ?? lang);
    const html = highlighter
      .codeToHtml(source.trim(), { lang, theme: 'github-dark-default' })
      .replace('<pre ', `<pre id="${id}" aria-labelledby="${id}-caption" `);
    return `<figure class="code-block" data-language="${lang}"><figcaption><span id="${id}-caption" class="code-title">${escapeHtml(name)}</span><span class="code-actions">${title ? `<span class="code-language">${labels[lang]}</span>` : ''}<button type="button" data-copy-code aria-controls="${id}" aria-label="Copy ${escapeHtml(name)} code" hidden>Copy</button></span></figcaption>${html}</figure>`;
  }
  /** @type {Set<string>} */
  const symbols = new Set();
  /** @type {Map<string, number>} */
  const occurrences = new Map();
  return {
    /**
     * @param {string} source
     * @param {string} [lang]
     * @param {string} [title]
     */
    code(source, lang = 'tsx', title = '') {
      if (!labels[lang]) throw new Error(`Unsupported documentation language: ${lang}`);
      // An unrelated guide edit should not renumber API, demo and component
      // examples. Count only repeats of the same target, including duplicates.
      const key = hash('sha256', JSON.stringify([lang, title, source.trim()])).slice(0, 16);
      const count = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, count);
      const id = `code-${key}-${count}`;
      return render(source, lang, title, id);
    },
    /**
     * Declaration text changes when a property is edited. Its public name
     * already identifies a unique section and also anchors its copy target.
     * @param {string} declaration
     * @param {string} symbol
     */
    apiCode(declaration, symbol) {
      if (!/^\w+$/.test(symbol)) throw new Error(`Invalid API symbol: ${symbol}`);
      if (symbols.has(symbol)) throw new Error(`Duplicate API symbol: ${symbol}`);
      symbols.add(symbol);
      return render(declaration, 'typescript', symbol, `code-api-${symbol}`);
    },
    dispose: () => highlighter.dispose(),
  };
}
