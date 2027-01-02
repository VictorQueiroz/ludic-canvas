/** The element with the focus, as seen from where `node` is. Outside a shadow root the document names only its host. */
export function activeElementFor(node: Node): Element | null {
  const scope = node.getRootNode();
  return (scope instanceof ShadowRoot ? scope.activeElement : null) ?? document.activeElement;
}
