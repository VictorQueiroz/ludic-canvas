import { createHighlighter } from 'shiki';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

/** The languages an example can be written in, with the names readers see. */
export const languages = {
  tsx: 'TSX',
  typescript: 'TypeScript',
  json: 'JSON',
  html: 'HTML',
  bash: 'Shell',
} as const;
export type Language = keyof typeof languages;

// All grammar work happens in the documentation build, with no browser dependency.
const theme = 'github-dark-default';
const highlighter = await createHighlighter({
  themes: [theme],
  langs: Object.keys(languages),
  engine: createJavaScriptRegexEngine(),
});

/** A source's lines as colored pieces, and the colors around them. */
export const highlight = (source: string, lang: Language) => highlighter.codeToTokens(source, { lang, theme });
