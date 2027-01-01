import type { ViewStyle } from 'ludic-canvas';
import type { Face } from './fonts.ts';

// The canvas stylesheet. Rules run in order over the semantic page; later ones win.

export interface Type {
  face: Face;
  size: number;
  /** Line height in CSS pixels. */
  line: number;
  color: string;
  emphasis: string;
  tracking?: number;
  upper?: boolean;
  align?: 'left' | 'center';
}
export interface Look {
  box: ViewStyle;
  type: Partial<Type>;
  hover?: ViewStyle;
  hoverColor?: string;
  /** A hairline along one side. */
  rule?: { side: 'top' | 'bottom' | 'left' | 'right'; color: string; width?: number };
  hidden?: boolean;
}
export interface Room {
  /** Width of the region being laid out, and of the window. */
  width: number;
  window: number;
  height: number;
}

const color = {
  page: '#101213',
  surface: '#171a1b',
  raised: '#1c211d',
  line: '#2d3132',
  text: '#f3f4ed',
  body: '#bec4c3',
  muted: '#a5aaa9',
  accent: '#c3f185',
  mint: '#a1e6cd',
  code: '#0c0e0f',
};
export const palette = color;

type Rule = [selector: string, look: (room: Room, element: HTMLElement) => Partial<Look>];

const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));
const mono = (size: number, tone: string, line = size * 1.6): Partial<Type> => ({
  face: 'mono',
  size,
  line,
  color: tone,
});
const type = (size: number, line: number, tone: string, face: Face = 'body'): Partial<Type> => ({
  face,
  size,
  line,
  color: tone,
});
const title = (size: number): Partial<Type> => ({
  face: 'body',
  size,
  line: Math.round(size * 1.14),
  color: color.text,
  emphasis: color.accent,
  tracking: -0.03,
});
const column = (padding: number, bottom: number, maxWidth: number): Partial<Look> => ({
  box: { width: '100%', maxWidth, alignSelf: 'center', paddingX: padding, paddingTop: 44, paddingBottom: bottom },
});
/** Equal columns that become a stack below `at` pixels. */
const columns = (room: Room, at: number, gap: number): ViewStyle =>
  room.width < at ? { gap } : { flexDirection: 'row', alignItems: 'stretch', gap };
const cell = (room: Room, at: number): ViewStyle => (room.width < at ? {} : { flex: 1, minWidth: 0 });
const pill = (background: string, border: string): ViewStyle => ({
  background,
  borderColor: border,
  borderWidth: 1,
  borderRadius: 6,
  paddingX: 18,
  paddingY: 12,
  alignSelf: 'flex-start',
});
const card: ViewStyle = {
  background: color.surface,
  borderColor: color.line,
  borderWidth: 1,
  borderRadius: 10,
};

const rules: Rule[] = [
  // Prose
  ['p,li,output,td,th', () => ({ type: type(16, 28, color.body), box: { marginBottom: 18 } })],
  ['a', () => ({ type: { color: color.accent, emphasis: color.accent }, hoverColor: color.text })],
  ['h1', (room) => ({ type: title(clamp(38, room.width * 0.055, 56)), box: { marginTop: 14, marginBottom: 22 } })],
  ['h2', (room) => ({ type: title(room.window < 680 ? 26 : 31), box: { marginBottom: 20 } })],
  ['h3', () => ({ type: title(20), box: { marginTop: 14, marginBottom: 12 } })],
  ['.lead', () => ({ type: type(19, 31, color.body), box: { maxWidth: 720, marginBottom: 26 } })],
  [
    '.eyebrow,.card-number,.aside-title,.game-kind',
    () => ({ type: { ...mono(11, color.accent), tracking: 0.08, upper: true }, box: { marginBottom: 12 } }),
  ],
  ['.anchor', () => ({ type: mono(17, color.muted) })],
  ['.text-link,.next-step', () => ({ type: type(15, 24, color.accent), box: { alignSelf: 'flex-start' } })],
  ['ul,ol', () => ({ box: { gap: 6, marginBottom: 18 } })],
  ['li', () => ({ box: { marginBottom: 0, paddingLeft: 20 } })],

  // Header
  [
    'header',
    (room) => ({
      box: {
        width: '100%',
        minHeight: 72,
        paddingX: Math.max(20, room.width * 0.05),
        paddingY: 14,
        flexDirection: room.width < 1000 ? 'column' : 'row',
        alignItems: room.width < 1000 ? 'flex-start' : 'center',
        justifyContent: 'space-between',
        gap: 12,
        background: color.page,
      },
      rule: { side: 'bottom', color: color.line },
    }),
  ],
  [
    '.brand',
    () => ({ type: type(18, 24, color.text, 'strong'), box: { flexDirection: 'row', alignItems: 'center', gap: 10 } }),
  ],
  [
    '.mark',
    () => ({
      type: { ...type(15, 18, color.page, 'strong'), align: 'center' },
      box: { width: 30, height: 30, paddingTop: 5, borderRadius: 15, background: color.accent },
    }),
  ],
  [
    '.version',
    () => ({
      type: mono(11, color.muted, 14),
      box: { borderWidth: 1, borderColor: color.line, borderRadius: 4, paddingX: 6, paddingY: 4 },
    }),
  ],
  [
    'header nav',
    (room) => ({
      box: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: room.width < 1000 ? 18 : 28,
        rowGap: 8,
      },
    }),
  ],
  [
    'header nav a',
    (_, element) => ({
      type: type(15, 22, element.hasAttribute('aria-current') ? color.accent : color.body),
      hoverColor: color.text,
    }),
  ],

  // Table of contents
  [
    '.page-toc',
    (room) => ({
      box: room.window <= 680 ? { padding: 20, gap: 14 } : { paddingLeft: 34, paddingRight: 18, paddingY: 38 },
      ...(room.window <= 680 ? { rule: { side: 'bottom', color: color.line } } : {}),
    }),
  ],
  ['summary', () => ({ type: type(15, 24, color.text), hoverColor: color.accent, box: { alignSelf: 'flex-start' } })],
  ['.page-toc summary', (room) => ({ hidden: room.window > 680 })],
  ['.page-toc div', () => ({ box: { gap: 11 } })],
  ['.page-toc a', () => ({ type: mono(12, color.body, 17), hoverColor: color.accent })],

  // Pages
  ['.page', (room) => ({ box: { width: '100%', minHeight: room.height } })],
  ['main', () => ({ box: { flexGrow: 1 } })],
  ['main.home', (room) => column(room.width < 680 ? 22 : room.width < 1000 ? 32 : 64, 60, 1280)],
  [
    'main.document',
    (room) => ({
      ...column(room.width < 680 ? 22 : 56, 70, 960),
      box: { ...column(room.width < 680 ? 22 : 56, 70, 960).box, alignSelf: 'flex-start' },
    }),
  ],
  ['main.components-document', (room) => column(room.width < 680 ? 14 : 28, 80, 1580)],
  ['main.play-document', (room) => column(room.width < 680 ? 12 : 32, 60, 1600)],
  ['main.performance-document,main.native-scroll-document', (room) => column(room.width < 680 ? 16 : 28, 80, 1280)],
  ['main.game-document', (room) => column(room.width < 760 ? 12 : 32, 44, room.width > 1400 ? 1536 : 1280)],
  ['main > section', () => ({ box: { marginTop: 40 } })],
  ['.document > section', () => ({ box: { paddingTop: 32 }, rule: { side: 'top', color: color.line } })],
  ['.api-entry h2', (room) => ({ type: { ...mono(room.window < 680 ? 19 : 24, color.text), tracking: 0 } })],
  [
    'footer',
    (room) => ({
      box: {
        width: '100%',
        paddingX: Math.max(22, room.width * 0.05),
        paddingY: 26,
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        gap: 12,
      },
      rule: { side: 'top', color: color.line },
    }),
  ],
  ['footer > span', () => ({ type: { ...type(13, 20, color.muted), emphasis: color.text } })],

  // Code
  [
    '.code-block',
    () => ({
      box: {
        marginTop: 8,
        marginBottom: 24,
        borderWidth: 1,
        borderColor: color.line,
        borderRadius: 9,
        overflow: 'hidden',
        background: color.code,
      },
    }),
  ],
  [
    '.code-block figcaption',
    () => ({
      box: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        minHeight: 44,
        paddingX: 16,
        paddingY: 7,
      },
      rule: { side: 'bottom', color: color.line },
    }),
  ],
  ['.code-title', () => ({ type: mono(12, color.text, 18), box: { flexShrink: 1 } })],
  ['.code-actions', () => ({ box: { flexDirection: 'row', alignItems: 'center', gap: 12 } })],
  ['.code-language', () => ({ type: mono(11, color.muted, 16) })],
  [
    'pre',
    (room) => ({
      type: mono(room.window < 680 ? 12 : 13, color.text, room.window < 680 ? 20 : 22),
      box: { padding: room.window < 680 ? 16 : 20 },
    }),
  ],

  // Shared pieces
  [
    'button',
    (_, element) => ({
      type: { ...type(14, 20, color.text), align: 'center' },
      box: {
        ...pill(color.surface, '#4a5150'),
        paddingX: 13,
        paddingY: 8,
        ...(element.matches(':disabled') ? { opacity: 0.45 } : {}),
      },
      hover: { background: '#2a312b' },
    }),
  ],
  [
    '.button',
    () => ({ type: type(15, 22, color.text), box: pill(color.page, color.line), hover: { background: color.raised } }),
  ],
  [
    '.button.primary,#performance-start,#performance-download',
    () => ({
      type: { ...type(15, 22, color.page, 'strong'), emphasis: color.page },
      box: pill(color.accent, color.accent),
      hover: { background: '#dcfab0' },
      hoverColor: color.page,
    }),
  ],
  [
    '[data-copy-code]',
    () => ({
      type: mono(11, color.text, 16),
      box: { paddingX: 10, paddingY: 4, borderRadius: 4 },
      hoverColor: color.accent,
    }),
  ],
  ['.actions', () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 6, marginBottom: 20 } })],
  ['label', () => ({ type: type(14, 20, color.body), box: { gap: 8 } })],
  [
    'label:has(input[type=checkbox])',
    () => ({ box: { flexDirection: 'row', alignItems: 'center', gap: 10 }, hoverColor: color.text }),
  ],
  [
    'table',
    () => ({ box: { borderWidth: 1, borderColor: color.line, borderRadius: 8, overflow: 'hidden', marginBottom: 24 } }),
  ],
  [
    'tr',
    (room, element) => ({
      box: { flexDirection: room.width < 620 && !element.closest('#performance-results') ? 'column' : 'row' },
      rule: { side: 'bottom', color: color.line },
    }),
  ],
  [
    'td,th',
    (room, element) => {
      const first = element.matches(':first-child');
      const results = Boolean(element.closest('#performance-results'));
      return {
        type: { ...type(15, 25, first ? color.text : color.body), emphasis: color.text },
        box: {
          marginBottom: 0,
          paddingX: 14,
          paddingTop: first || results || room.width >= 620 ? 12 : 0,
          paddingBottom: 12,
          ...(results
            ? { flex: 1 }
            : room.width < 620
              ? {}
              : { flex: element.parentElement?.childElementCount === 2 && !first ? 2.6 : 1 }),
        },
      };
    },
  ],
  ['th', () => ({ type: type(15, 25, color.text, 'strong'), box: { background: color.surface } })],
  [
    '.doc-callout,.scope-note',
    () => ({ box: { ...card, paddingX: 22, paddingTop: 20, paddingBottom: 4, marginTop: 10, marginBottom: 24 } }),
  ],
  ['.doc-callout strong', () => ({ type: type(16, 24, color.mint, 'strong'), box: { marginBottom: 8 } })],

  // Guide
  ['.learning-path', () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 10 } })],
  [
    '.learning-path a',
    (room) => ({
      box: { ...card, padding: 18, gap: 8, width: room.width < 620 ? '100%' : '48.5%', flexGrow: 1 },
      hover: { borderColor: color.accent, background: color.raised },
    }),
  ],
  ['.learning-path span', () => ({ type: mono(11, color.accent) })],
  ['.learning-path strong', () => ({ type: type(17, 24, color.text, 'strong') })],
  ['.learning-path small', () => ({ type: type(14, 22, color.body) })],
  [
    '.architecture-line',
    () => ({
      type: type(15, 20, color.accent),
      box: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 20 },
    }),
  ],
  ['.architecture-line b', () => ({ box: { ...card, paddingX: 12, paddingY: 10 } })],

  // Overview
  [
    '.hero',
    (room) => ({
      box: { ...columns(room, 860, 40), marginTop: 8, alignItems: room.width < 860 ? 'stretch' : 'center' },
    }),
  ],
  ['.hero-copy', (room) => ({ box: cell(room, 860) })],
  [
    '.hero h1',
    (room) => ({
      type: title(room.width < 860 ? clamp(44, room.width * 0.13, 74) : clamp(48, room.width * 0.062, 82)),
    }),
  ],
  ['.hero-note', () => ({ type: { ...mono(12, color.muted, 20), emphasis: color.accent } })],
  ['.motion-study', (room) => ({ box: { ...(room.width < 860 ? {} : { flex: 1.16 }), marginBottom: 8 } })],
  ['.motion-study canvas', () => ({ box: { width: '100%', aspectRatio: 8 / 7 } })],
  [
    '.motion-study figcaption',
    () => ({
      box: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        paddingTop: 12,
      },
      rule: { side: 'top', color: color.line },
    }),
  ],
  ['.motion-study figcaption > div:first-child', () => ({ type: { ...mono(12, color.text), emphasis: color.muted } })],
  ['.motion-study [role=group]', () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 } })],
  ['.motion-study button', () => ({ type: mono(12, color.body, 18), box: { paddingX: 10 } })],
  ['.motion-study [data-play]', () => ({ type: { color: color.text }, box: { minWidth: 124, borderRadius: 18 } })],
  ['.motion-study:not([hidden]) + .hero-system', () => ({ hidden: true })],
  ['.hero-system', (room) => ({ box: { ...card, ...cell(room, 860), padding: 24 } })],
  [
    '.system-title,.system-foot',
    () => ({ type: mono(10, color.muted), box: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 } }),
  ],
  ['.system-title', () => ({ box: { marginBottom: 24 } })],
  ['.system-foot', () => ({ box: { marginTop: 20 } })],
  [
    '.pipeline-step',
    () => ({
      box: { ...card, background: color.page, flexDirection: 'row', alignItems: 'center', gap: 16, padding: 16 },
    }),
  ],
  ['.pipeline-step div', () => ({ box: { flex: 1, minWidth: 0, gap: 4 } })],
  ['.step-number', () => ({ type: mono(12, color.accent) })],
  ['.pipeline-step strong', () => ({ type: type(18, 24, color.text) })],
  ['.pipeline-step div span', () => ({ type: type(13, 18, color.muted) })],
  [
    '.pipeline-step b',
    () => ({
      type: mono(11, color.accent, 16),
      box: { background: color.raised, borderRadius: 4, paddingX: 8, paddingY: 5 },
    }),
  ],
  ['.pipeline-wire', () => ({ box: { width: 1, height: 22, marginLeft: 36, background: '#4a5150' } })],
  [
    '.feature-strip',
    () => ({
      box: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingY: 22, marginTop: 24 },
      rule: { side: 'top', color: color.line },
    }),
  ],
  [
    '.feature-strip span',
    (room) => ({
      type: { ...mono(12, color.muted, 18), emphasis: color.text },
      box: { flexGrow: 1, minWidth: room.width < 680 ? '45%' : 150 },
    }),
  ],
  [
    '.section-heading',
    (room) => ({
      box: {
        ...columns(room, 760, 14),
        justifyContent: 'space-between',
        alignItems: room.width < 760 ? 'stretch' : 'flex-end',
        marginBottom: 14,
      },
    }),
  ],
  ['.section-heading > *', (room) => ({ box: room.width < 760 ? {} : { flexShrink: 1 } })],
  ['.section-heading p:not(.eyebrow)', () => ({ type: type(15, 24, color.muted) })],
  ['.game-embed', () => ({ box: { height: 822 } })],
  ['.game-embed iframe', () => ({ box: { height: '100%' } })],
  [
    '.game-showcase-foot',
    () => ({
      box: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, paddingTop: 18 },
    }),
  ],
  ['.game-showcase-foot p', () => ({ type: type(14, 24, color.muted), box: { marginBottom: 0 } })],
  [
    '.three-example-callout',
    (room) => ({
      box: {
        ...card,
        ...columns(room, 760, 16),
        background: ['#22321f', '#141a18'],
        padding: room.width < 760 ? 22 : 30,
        justifyContent: 'space-between',
        alignItems: room.width < 760 ? 'flex-start' : 'center',
      },
    }),
  ],
  ['.three-example-callout .button', (room) => ({ box: room.width < 760 ? {} : { alignSelf: 'center' } })],
  ['.three-example-callout > div', () => ({ box: { flexShrink: 1 } })],
  ['.three-example-callout h3', () => ({ type: title(27), box: { marginTop: 0 } })],
  ['.demo-shell', () => ({ box: { ...card, overflow: 'hidden' } })],
  [
    '.demo-toolbar,.demo-bottom',
    () => ({
      box: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        paddingX: 16,
        paddingY: 11,
      },
    }),
  ],
  ['.demo-toolbar', () => ({ rule: { side: 'bottom', color: color.line } })],
  ['.demo-bottom', () => ({ type: mono(11, color.muted), rule: { side: 'top', color: color.line } })],
  ['.demo-bottom label', () => ({ type: mono(11, color.body) })],
  ['.demo-toolbar [role=group]', () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 } })],
  ['.demo-indicator', () => ({ type: mono(10, color.muted) })],
  [
    '.example-tab,.game-toolbar button',
    (_, element) => ({
      type: { color: element.matches('[aria-pressed=true]') ? color.accent : color.muted },
      box: {
        background: element.matches('[aria-pressed=true]') ? color.raised : color.surface,
        borderColor: element.matches('[aria-pressed=true]') ? color.accent : color.line,
      },
    }),
  ],
  ['.canvas-wrap', () => ({ box: { width: '100%', maxWidth: 720, alignSelf: 'center' } })],
  ['#demo', (room) => ({ box: { width: '100%', height: room.width < 680 ? 430 : 390 } })],
  [
    '#demo-status',
    () => ({ type: mono(12, color.muted, 19), box: { paddingX: 20, minHeight: 44, marginBottom: 0, paddingTop: 6 } }),
  ],
  [
    '.principles',
    (room) => ({ box: { ...columns(room, 760, 32), paddingBottom: 30 }, rule: { side: 'bottom', color: color.line } }),
  ],
  ['.principles article', (room) => ({ box: cell(room, 760) })],
  ['.principles p', () => ({ type: type(15, 26, color.body) })],
  ['.start-section', (room) => ({ box: columns(room, 860, 40) })],
  ['.start-section > *', (room) => ({ box: cell(room, 860) })],
  ['.start-section > .code-block', (room) => ({ box: room.width < 860 ? {} : { flex: 1.3, alignSelf: 'flex-start' } })],
  ['.scope-note p', () => ({ type: type(15, 26, color.body) })],

  // Components
  [
    '.controls-toolbar',
    () => ({
      box: {
        ...card,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 26,
        rowGap: 12,
        paddingX: 20,
        paddingY: 16,
        marginTop: 6,
        marginBottom: 24,
      },
    }),
  ],
  ['.controls-toolbar > span', () => ({ type: type(14, 20, color.muted) })],
  ['.controls-previews', (room) => ({ box: columns(room, 900, 24) })],
  ['.control-preview', (room) => ({ box: { ...card, ...cell(room, 900), marginTop: 0, overflow: 'hidden' } })],
  ['.control-preview-heading', () => ({ box: { padding: 22, paddingBottom: 6 } })],
  ['.control-preview-heading h2', () => ({ type: title(22) })],
  ['.control-surface', (room) => ({ box: { height: room.window <= 550 ? 760 : 720 } })],
  [
    '.control-frame-stats',
    () => ({ type: mono(11, color.muted, 18), box: { paddingX: 18, paddingY: 14, marginBottom: 0 } }),
  ],
  ['.controls-guide', () => ({ box: { maxWidth: 1120 } })],
  [
    '.component-contracts',
    () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 24, marginBottom: 44 } }),
  ],
  [
    '.component-contracts article',
    (room) => ({ box: { ...card, padding: 22, width: room.width < 760 ? '100%' : '48%', flexGrow: 1 } }),
  ],
  ['.component-contracts h3', () => ({ box: { marginTop: 0 } })],
  ['.component-contracts p', () => ({ type: type(15, 25, color.body) })],
  [
    '.controls-next',
    (room) => ({
      box: {
        ...columns(room, 760, 16),
        alignItems: room.width < 760 ? 'stretch' : 'center',
        marginTop: 30,
        paddingTop: 28,
      },
      rule: { side: 'top', color: color.line },
    }),
  ],
  ['.controls-next > div', (room) => ({ box: cell(room, 760) })],

  // Play
  [
    '.play-layout',
    (room) => ({ box: { ...columns(room, 1100, 26), alignItems: room.width < 1100 ? 'stretch' : 'flex-start' } }),
  ],
  [
    '.game-picker',
    (room) => ({
      box:
        room.width < 1100
          ? { gap: 14, ...(room.width < 680 ? {} : { flexDirection: 'row', flexWrap: 'wrap' }) }
          : { width: 240, gap: 16 },
    }),
  ],
  [
    '.game-card',
    (room, element) => {
      const on = element.matches('[aria-pressed=true]');
      return {
        box: {
          ...card,
          padding: 0,
          paddingX: 0,
          paddingY: 0,
          overflow: 'hidden',
          alignSelf: 'stretch',
          borderColor: on ? color.accent : color.line,
          background: on ? color.raised : color.surface,
          ...(room.width >= 1100 ? {} : room.width >= 680 ? { flex: 1, minWidth: 0 } : { flexDirection: 'row' }),
        },
        type: { align: 'left' },
        hover: { borderColor: color.mint },
      };
    },
  ],
  [
    '.game-thumbnail',
    (room) => ({
      box: {
        background: '#09141d',
        ...(room.width < 680 ? { width: '40%', height: 150 } : { width: '100%', aspectRatio: 1.6 }),
      },
    }),
  ],
  ['.game-thumbnail img', () => ({ box: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' } })],
  [
    '.game-kind',
    () => ({
      type: { ...mono(9, color.text, 13), tracking: 0 },
      box: {
        position: 'absolute',
        left: 8,
        top: 8,
        marginBottom: 0,
        paddingX: 7,
        paddingY: 4,
        borderRadius: 4,
        background: '#101213e8',
      },
    }),
  ],
  ['.game-card-copy', () => ({ box: { flexShrink: 1, padding: 16, gap: 7 } })],
  ['.game-card-copy strong', () => ({ type: type(19, 24, color.text, 'strong') })],
  ['.game-card-copy > span', () => ({ type: type(14, 21, color.body) })],
  ['.game-card-copy .game-card-action', () => ({ type: { color: color.accent } })],
  ['.game-picker-note', () => ({ type: type(13, 20, color.muted), box: { width: '100%', marginBottom: 0 } })],
  ['.example-viewer', (room) => ({ box: { ...card, overflow: 'hidden', ...cell(room, 1100) } })],
  [
    '.example-viewer-heading',
    () => ({
      box: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 14,
        padding: 18,
      },
    }),
  ],
  ['.example-viewer-heading h2', () => ({ type: title(25), box: { marginBottom: 0 } })],
  ['.example-viewer-heading .eyebrow', () => ({ box: { marginBottom: 6 } })],
  ['#example-player', (room) => ({ box: { width: '100%', height: room.window <= 680 ? 720 : 760 } })],
  [
    '.example-announcement',
    () => ({ type: type(13, 20, color.muted), box: { paddingX: 18, paddingY: 10, marginBottom: 0 } }),
  ],
  ['.integration-grid,.game-notes', (room) => ({ box: { ...columns(room, 760, 28), marginBottom: 16 } })],
  ['.integration-grid article,.game-notes article', (room) => ({ box: cell(room, 760) })],
  ['.integration-grid p,.game-notes p', () => ({ type: type(15, 26, color.body) })],
  ['.game-notes h2', () => ({ type: title(20), box: { marginBottom: 12 } })],
  ['.gallery-boundary', () => ({ type: type(15, 26, color.muted), box: { marginTop: 30, maxWidth: 900 } })],
  [
    '.game-heading',
    (room) => ({
      box: {
        ...columns(room, 760, 14),
        justifyContent: 'space-between',
        alignItems: room.width < 760 ? 'flex-start' : 'flex-end',
        marginBottom: 20,
      },
    }),
  ],
  ['.game-heading > div', () => ({ box: { flexShrink: 1, maxWidth: 720 } })],
  ['.game-frame,.survey-frame', () => ({ box: { ...card, marginTop: 0, overflow: 'hidden' } })],
  [
    '.game-toolbar,.survey-status',
    () => ({
      type: mono(11, color.muted),
      box: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        minHeight: 46,
        paddingX: 16,
        paddingY: 9,
      },
    }),
  ],
  ['.game-toolbar > div', () => ({ box: { flexDirection: 'row', alignItems: 'center', gap: 14 } })],
  ['.game-toolbar label', () => ({ type: mono(11, color.body) })],
  ['.game-toolbar button', () => ({ type: mono(11, color.text, 16), box: { paddingX: 10, paddingY: 5 } })],
  [
    '#game-stage',
    (room, element) => ({
      box: {
        height: room.width <= 760 ? 700 : 720,
        width: '100%',
        alignSelf: 'center',
        ...(element.matches('.preview-compact') ? { maxWidth: 390 } : {}),
      },
    }),
  ],
  ['#survey-stage', (room) => ({ box: { height: room.window <= 400 ? 680 : room.window <= 850 ? 720 : 760 } })],
  ['.survey-integration', () => ({ box: { maxWidth: 860, width: '100%', alignSelf: 'center' } })],

  // Performance and scrolling experiments
  [
    'form',
    () => ({
      box: {
        ...card,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-end',
        gap: 18,
        padding: 20,
        marginBottom: 18,
      },
    }),
  ],
  ['.profile-option', () => ({ box: { maxWidth: 250, minHeight: 42 } })],
  ['output', () => ({ box: { minHeight: 28 } })],
  ['.performance-stage', () => ({ box: { height: 542, width: '100%' } })],
  ['details', () => ({ box: { marginBottom: 24, gap: 12 } })],
  ['.page-toc', () => ({ box: { marginBottom: 0 } })],
  ['pre[data-island]', () => ({ box: { height: 420 } })],
  ['.method', () => ({ box: { maxWidth: 900 } })],
  ['.method h2', () => ({ box: { marginTop: 22 } })],
  ['.scroll-actions', () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 18 } })],
  ['.scroll-comparison', (room) => ({ box: { ...columns(room, 900, 24), marginBottom: 24 } })],
  ['.scroll-comparison section', (room) => ({ box: { ...cell(room, 900), justifyContent: 'flex-end' } })],
  ['.scroll-comparison h2', () => ({ type: title(22), box: { marginBottom: 10 } })],
  ['.scroll-viewport,.canvas-reference', () => ({ box: { width: '100%', maxWidth: 480, height: 384 } })],
  ['.scroll-comparison output', () => ({ box: { marginTop: 10 } })],
  ['.selection-examples', () => ({ box: { flexDirection: 'row', flexWrap: 'wrap', gap: 20, marginBottom: 20 } })],
  ['.selection-example', () => ({ box: { width: 520, maxWidth: '100%', height: 760 } })],
  ['.map-example', () => ({ box: { width: '100%', maxWidth: 640, height: 300 } })],

  ['form button', () => ({ box: { alignSelf: 'flex-end' } })],
  [':is(.game-heading,.example-viewer-heading) > .text-link', () => ({ box: { alignSelf: 'flex-end' } })],

  // A page's last paragraph in a box leaves the spacing to the box.
  [
    ':is(article,.section-heading,.three-example-callout,.game-heading) > :last-child, :is(article,.section-heading,.three-example-callout,.game-heading) > div > :last-child',
    () => ({ box: { marginBottom: 0 } }),
  ],
];

/** A framed game keeps only its toolbar and stage, filling the frame. */
const framed: Rule[] = [
  ['header,footer,.game-heading,.game-notes,.survey-integration', () => ({ hidden: true })],
  [
    'main.game-document',
    () => ({ box: { padding: 0, paddingX: 0, paddingTop: 0, paddingBottom: 0, maxWidth: '100%' } }),
  ],
  ['.game-frame,.survey-frame', () => ({ box: { flexGrow: 1, borderWidth: 0, borderRadius: 0 } })],
  ['#game-stage,#survey-stage', () => ({ box: { height: 'auto', flexGrow: 1, minHeight: 560 } })],
];

const base: Type = { face: 'body', size: 16, line: 28, color: color.body, emphasis: color.text };

/** What an element looks like in the space available. `inherited` is its parent's text. */
export function look(element: HTMLElement, room: Room, inherited: Type = base): Omit<Look, 'type'> & { type: Type } {
  const result: Omit<Look, 'type'> & { type: Type } = { box: {}, type: { ...inherited } };
  const apply = (list: Rule[]) => {
    for (const [selector, rule] of list) {
      if (!element.matches(selector)) continue;
      const { box, type: text, hover, ...rest } = rule(room, element);
      Object.assign(result, rest);
      Object.assign(result.box, box);
      Object.assign(result.type, text);
      if (hover) result.hover = { ...result.hover, ...hover };
    }
  };
  apply(rules);
  if (document.body.matches('.embedded')) apply(framed);
  return result;
}
export const plain = base;
