import { useMemo, useSyncExternalStore } from 'react';
import type { TextDocument } from './document.ts';
import { Text } from './primitives.ts';
import type { TextProps } from './runtime/types.ts';

export interface DocTextProps extends Omit<TextProps, 'children' | 'spans'> {
  document: TextDocument;
  /** Zero-based. A row that does not exist is empty. */
  row: number;
}

/**
 * Text from a row of a document. It holds the row's string only while it is mounted. Edits elsewhere
 * in the document do not render it again, and its parent's renders do not decode the row again.
 */
export function DocText({ document, row, ...props }: DocTextProps) {
  const id = useSyncExternalStore(
    document.subscribe,
    () => document.rowId(row),
    () => document.rowId(row),
  );
  // Within a document an id is never given to other text, so it stands for the words.
  const text = useMemo(() => (id ? document.text(row) : ''), [document, row, id]);
  return <Text {...props}>{text}</Text>;
}
