import { cachedShape, shapeKey, type ShapedText, type TextStyle } from '../gfx/font.ts';
import type { NativeTextRun } from '../platform/contracts.ts';
import type { HostNode } from './nodes.ts';
import type { PaintFrame } from './paint.ts';
import type { TextStyleProp } from './types.ts';

const placement = ['position', 'left', 'top', 'width', 'flexShrink', 'paddingX'];
const textStyles = new Set([
  ...placement,
  'fontSize',
  'fontFamily',
  'textAlign',
  'color',
  'maxLines',
  'textWrap',
  'textOverflow',
]);
const textProps = new Set(['children', 'style', 'reusePaint', 'pointerEvents']);
const viewStyles = new Set([
  ...placement,
  'height',
  'flexDirection',
  'alignItems',
  'justifyContent',
  'paddingLeft',
  'paddingRight',
  'overflow',
]);
const viewProps = new Set([
  'reusePaint',
  'style',
  'children',
  'role',
  'label',
  'selected',
  'positionInSet',
  'setSize',
  'tabIndex',
  'onPress',
  'onHover',
]);

function allowed(obj: object, keys: Set<string>) {
  if (Object.getPrototypeOf(obj) !== Object.prototype && Object.getPrototypeOf(obj) !== null) return false;
  return Object.keys(obj).every((key) => keys.has(key));
}

/** Never retain a native handle or glyph array here. The node or font book owns it. */
export interface ReusablePaint {
  reduced: boolean;
  text?:
    | { native: true; emphasis: string }
    | { key: string; style: TextStyle; width: number; content: string; emphasis: string };
}

function idle(node: HostNode) {
  return (
    !node.textSelection &&
    !node.hovered &&
    !node.pressed &&
    !node.focused &&
    !node.hoverT &&
    !node.pressT &&
    !node.focusT
  );
}

export function rememberPaint(node: HostNode, frame: PaintFrame, shape?: ShapedText): ReusablePaint | undefined {
  if (!idle(node)) return;
  // Autoreversed and keyframe endpoints may stay different from the target.
  for (const tween of node.tweens.values())
    if (tween.spec || tween.from.some((value, i) => value !== tween.to[i])) return;
  const props = node.props,
    style = props.style;
  const reduced = frame.reducedMotion;
  if (
    node.type === 'view' &&
    (!props.role || props.role === 'option' || props.role === 'button') &&
    allowed(props, viewProps) &&
    (!style || ((!style.overflow || style.overflow === 'hidden') && allowed(style, viewStyles)))
  )
    return { reduced };
  if (
    node.type !== 'text' ||
    !style ||
    typeof (style as TextStyleProp).color !== 'string' ||
    !allowed(style, textStyles) ||
    !allowed(props, textProps) ||
    (props.pointerEvents && props.pointerEvents !== 'none') ||
    node.children.length ||
    typeof props.children !== 'string'
  )
    return;
  if (node.ctx.nativeText && frame.batch.textRun)
    return { reduced, text: { native: true, emphasis: frame.emphasisColor } };
  if (!shape) return;
  const key = shapeKey(shape);
  if (key === undefined) return;
  return {
    reduced,
    text: { key, style: node.textStyle(), width: node.box.w, content: node.text, emphasis: frame.emphasisColor },
  };
}

export function reusablePaint(node: HostNode, frame: PaintFrame): true | ShapedText | NativeTextRun | undefined {
  const saved = node.reusablePaint;
  if (!saved || saved.reduced !== frame.reducedMotion || !idle(node)) return;
  const text = saved.text;
  if (!text) return true;
  if (node.children.length || frame.emphasisColor !== text.emphasis) return;
  if ('native' in text) return frame.batch.textRun && node.plainNativePaintRun();
  if (node.ctx.nativeText || node.text !== text.content || node.box.w !== text.width || node.textStyle() !== text.style)
    return;
  return cachedShape(frame.fonts, text.key);
}
