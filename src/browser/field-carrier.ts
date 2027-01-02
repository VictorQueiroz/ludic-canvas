import type { Box, HostNode } from '../runtime/nodes.ts';

/** Where an editor goes: a box that a browser animation can move, in a frame that can cut it. They are
 * there from the start, because an editor that changes its parent loses the focus and its undo history. */
export interface EditorHost {
  frame: HTMLElement;
  box: HTMLElement;
}
/** Where an editor is in its box. `box` and `clip` replace those the painter stored on the node. */
export interface EditorPlace {
  box: Box;
  clip: Box | undefined;
  opacity: number;
}
/** Keeps editors with layers that something else moves. */
export interface FieldCarrier {
  /** Called for each editor after each paint. */
  place(node: HostNode, host: EditorHost): EditorPlace;
  /** Called after the last of them. */
  placed(): void;
}

const resting = 'position:absolute;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;pointer-events:none';
const attach = (element: HTMLElement, css: string) => {
  if (element.dataset.box === css) return;
  element.dataset.box = css;
  element.style.cssText = css;
};
/** Whether the user is in this editor. In another parent it would lose its undo history, and in some browsers also
 * the focus and a composition. `moveBefore` keeps those two, but not the history. */
export const held = (editor: Element) => editor.isConnected && editor.contains(document.activeElement);
export function createEditorHost(): EditorHost {
  const frame = document.createElement('div');
  const box = document.createElement('div');
  frame.dataset.ludicEditorFrame = '';
  frame.append(box);
  return restEditorHost({ frame, box });
}
/** Back to where neither element has an effect. */
export function restEditorHost(host: EditorHost): EditorHost {
  attach(host.frame, resting);
  attach(host.box, resting);
  for (const animation of host.box.getAnimations()) animation.cancel();
  return host;
}
/** Shows the box through `clip`, and where `matrix` puts it while nothing animates it. */
export function poseEditorHost({ frame, box }: EditorHost, clip: Box | undefined, matrix: string, opacity: number) {
  const size = clip ? `left:${clip.x}px;top:${clip.y}px;width:${clip.w}px;height:${clip.h}px;overflow:clip` : '';
  const offset = clip ? `left:${-clip.x}px;top:${-clip.y}px;` : '';
  attach(frame, `${resting};${size}`);
  attach(box, `${resting};${offset}transform-origin:0 0;will-change:transform;transform:${matrix};opacity:${opacity}`);
}
