// Append record kinds; never renumber. All fixed fields are little-endian u32.
export const version = 1;
export const semanticVersion = 2;
export const layouts = {
  Lifecycle: ['phase', 'handle', 'id', 'positionLow', 'positionHigh', 'velocityLow', 'velocityHigh'],
  Channel: [
    'node',
    'generation',
    'property',
    'handle',
    'id',
    'action',
    'fromLow',
    'fromHigh',
    'targetLow',
    'targetHigh',
  ],
  Geometry: ['version', 'bytes', 'count', 'passes'],
  Box: ['id', 'generation', 'parent', 'xBits', 'yBits', 'widthBits', 'heightBits', 'removed'],
  Draw: [
    'version',
    'bytes',
    'root',
    'serial',
    'base',
    'format',
    'epoch',
    'widthBits',
    'heightBits',
    'physicalWidth',
    'physicalHeight',
    'timeLow',
    'timeHigh',
    'resources',
    'commands',
    'runs',
  ],
  Range: ['reference', 'start', 'count'],
  Batch: ['version', 'bytes', 'count'],
  Request: ['id', 'key'],
  Record: ['bytes', 'kind', 'id', 'key', 'value'],
};
export const kinds = { Create: 1, Insert: 2, Update: 3, Text: 4, Remove: 5, Resource: 6, SemanticReset: 7 };
export const values = { Clear: 0, String: 1, Number: 2, Boolean: 3 };
export const hosts = { view: 1, text: 2, image: 3, line: 4, rects: 5, texts: 6 };
export const styles = {
  display: 1,
  position: 2,
  flexDirection: 3,
  justifyContent: 4,
  alignItems: 5,
  alignSelf: 6,
  alignContent: 7,
  flexWrap: 8,
  overflow: 9,
  flex: 10,
  flexGrow: 11,
  flexShrink: 12,
  flexBasis: 13,
  aspectRatio: 14,
  width: 15,
  height: 16,
  minWidth: 17,
  minHeight: 18,
  maxWidth: 19,
  maxHeight: 20,
  top: 21,
  left: 22,
  right: 23,
  bottom: 24,
  margin: 25,
  marginX: 26,
  marginY: 27,
  marginTop: 28,
  marginBottom: 29,
  marginLeft: 30,
  marginRight: 31,
  padding: 32,
  paddingX: 33,
  paddingY: 34,
  paddingTop: 35,
  paddingBottom: 36,
  paddingLeft: 37,
  paddingRight: 38,
  gap: 39,
  rowGap: 40,
  columnGap: 41,
  opacity: 42,
  translateX: 43,
  translateY: 44,
  scale: 45,
  scaleX: 46,
  scaleY: 47,
  rotate: 48,
  anchorX: 49,
  anchorY: 50,
  background: 51,
  borderColor: 52,
  borderWidth: 53,
  borderRadius: 54,
  backdropBlur: 55,
  breathe: 56,
  color: 57,
  emphasisColor: 58,
  fontSize: 59,
  fontFamily: 60,
  fontKerning: 61,
  lineHeight: 62,
  letterSpacing: 63,
  textWrap: 64,
};
export const props = {
  zIndex: 101,
  label: 102,
  disabled: 103,
  rich: 104,
  src: 105,
  src2: 106,
  mix: 107,
  fill: 108,
  fillColor: 109,
  pointerEvents: 110,
  userSelect: 111,
  layer: 112,
  touchMomentum: 113,
  scrollMode: 114,
  keyboardScroll: 115,
  color: 116,
  speed: 117,
  dash: 118,
  width: 119,
  relative: 120,
};
export const state = {
  hidden: 201,
  measuredWidth: 202,
  measuredHeight: 203,
};
export const phases = { started: 1, interrupted: 2, completed: 3 };
export const actions = { spring: 1, snap: 2, stop: 3 };

// Ordered transport slots. Append within each group; never reuse a tag.
export const semantics = [
  ['', 1, 'Number', 'parent'],
  ['', 2, 'String', 'id role label'],
  ['', 5, 'Number', 'x y width height opacity'],
  ['', 10, 'Boolean', 'disabled hidden'],
  ['', 12, 'Number', 'tabIndex'],
  ['', 13, 'Boolean', 'checked selected expanded'],
  ['', 16, 'Number', 'valueMin valueMax valueNow'],
  ['', 19, 'String', 'valueText'],
  ['', 20, 'Boolean', 'modal'],
  ['', 21, 'String', 'href'],
  ['', 22, 'Number', 'level'],
  ['clip', 40, 'Number', 'x y w h'],
  ['editor', 60, 'String', 'value'],
  ['editor', 61, 'Boolean', 'multiline'],
  ['editor', 62, 'String', 'placeholder'],
  ['editor', 63, 'Boolean', 'readOnly'],
  ['editor', 64, 'Number', 'maxLength'],
  ['editor', 65, 'String', 'type inputMode autoComplete'],
  ['editor', 68, 'Boolean', 'spellCheck'],
  ['editor', 69, 'String', 'dir error'],
  ['editor.textStyle', 80, 'String', 'fontFamily'],
  ['editor.textStyle', 81, 'Number', 'fontSize lineHeight letterSpacing'],
  ['editor.textStyle', 84, 'String', 'color textAlign'],
  ['editor.textStyle', 86, 'Number', 'padding'],
  ['editor.foreground', 100, 'Number', '0 1 2 3'],
] as const;

interface ModuleBinding {
  /** Name of the generated TypeScript type. */
  type: string;
  /** C or C++ files declaring the exports. */
  sources: readonly string[];
  /** Matches one declaration into the groups `result`, `name` and `list`. */
  pattern: RegExp;
  /** Exports added after the ABI version was fixed. An older module can lack them. */
  optional: readonly string[];
  /** Whether callers negotiate exports by name instead of requiring all of them. */
  selective: boolean;
  /** Import path of the shared export check, from `file`. */
  helper: string;
  file: string;
}
export const modules: readonly ModuleBinding[] = [
  {
    type: 'EngineExports',
    sources: ['native/engine/abi.h'],
    pattern: /^(?<result>(?:const )?\w+[ *]+)(?<name>lc_\w+)\((?<list>[^)]*)\);/gm,
    optional: [],
    selective: true,
    helper: '../../wasm/exports.ts',
    file: 'src/runtime/engine/exports.ts',
  },
  {
    // Test-only exports of the engine contract build.
    type: 'ContractExports',
    sources: ['native/engine/contract.cpp', 'native/engine/mutation-contract.cpp'],
    pattern: /export_name\("(?<name>\w+)"\)\)\)\s*(?<result>[\w:]+[ *]+)\w+\((?<list>[^)]*)\)/g,
    optional: [],
    selective: false,
    helper: '../../src/wasm/exports.ts',
    file: 'native/engine/contract-exports.ts',
  },
  {
    type: 'LayoutExports',
    sources: ['native/layout/yoga_bridge.cpp'],
    pattern: /LC_EXPORT\((?<name>\w+)\)\s*(?<result>[\w:]+[ *]+)\k<name>\((?<list>[^)]*)\)/g,
    optional: ['lcl_margin_bottom'],
    selective: false,
    helper: './exports.ts',
    file: 'src/wasm/layout-exports.ts',
  },
];
