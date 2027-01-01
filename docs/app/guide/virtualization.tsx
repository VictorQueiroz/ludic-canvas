import { Code } from '../code.tsx';

export function Virtualization() {
  return (
    <>
      <p>
        Use ordinary components for small HUDs and short menus. Use <code>VirtualList</code> for a large, fixed-height
        collection: it mounts the viewport and overscan while your application owns the full dataset and selection.
      </p>
      <p>
        Use <code>getItemTransition(item, index)</code> to return <code>enter</code>, <code>exit</code> or{' '}
        <code>move</code> props for mounted rows. Keep keys stable across reorders. Entry runs on mount, including when
        a row scrolls into the window. Removing a key starts its exit without keeping input or accessibility ownership.
        Merely scrolling a row out of the mounted window skips its exit. A viewport anchor stays put while other rows
        move.
      </p>
      <Code>{`import { useState } from 'react';
import { VirtualList, createVirtualListHandle, Text } from 'ludic-canvas';

interface Item { id: string; name: string; }
const key = (item: Item) => item.id;
function Inventory({ items }: { items: readonly Item[] }) {
  const [list] = useState(createVirtualListHandle);
  const [selected, select] = useState<string>();
  return <VirtualList label="Inventory" items={items}
    getItemKey={key} getItemLabel={(item) => item.name}
    selectedKey={selected} onItemPress={(item) => select(item.id)}
    itemHeight={48} gap={4} contentPadding={12} handle={list}
    getItemTransition={() => ({
      exit: { opacity: 0, duration: 120 },
      move: { type: 'spring', response: 300, dampingFraction: 0.85 },
    })}
    style={{ flex: 1 }}
    rowStyle={(_item, _index, state) => ({
      background: state.focused ? '#516b80' : state.selected ? '#3b4f3b' : '#23342c',
      padding: 10, justifyContent: 'center',
    })}
    renderItem={(item) => <Text>{item.name}</Text>} />;
}`}</Code>
      <p>
        Keep item keys stable and update arrays immutably. Rows may unmount, so store persistent item state outside
        them. The initial key/index metadata remains linear in item count; mounted React/Yoga nodes scale with the
        visible window and overscan. Fixed row height is explicit: supply a larger height when text scale or
        localization needs more space.
      </p>

      <p>
        Arrow keys, Home/End, PageUp/PageDown, prefix search and <code>ui.navigate()</code> use logical items and skip
        disabled choices. Both <code>rowStyle</code> and <code>renderItem</code> receive the same row state. Use{' '}
        <code>focused</code> for a keyboard highlight: it clears on blur, while <code>active</code> still marks the tab
        stop. The application controls <code>selected</code> independently. Options expose logical position/size and one
        Tab stop. Active, pending-focus and pointer targets can retain three extra rows.
      </p>
      <Code title="Focus and scrolling">{`// A running game loop supplies the next frame automatically.
const focused = await list.focusKey(item.id);

// With a manually driven, stopped root, queue first, then draw:
const pending = list.focusIndex(3999);
ui.frame();
const didFocus = await pending;

// An ordinary ScrollArea can also expose a typed scroll handle:
const scroll = createScrollHandle(); // Pass to <ScrollArea scrollHandle={scroll}>
scroll.scrollTo(240); // Applied and clamped during the next frame
const state = scroll.getSnapshot(); // Cached immutable CSS-pixel state`}</Code>
      <p>
        Focus requests resolve false on missing/disabled targets, modal rejection, supersession, removal or teardown.
        The last active row remains available for modal focus return. Reordering uses stable keys, and a surviving
        viewport anchor follows data and explicit height changes.
      </p>

      <p>
        To open a list with a specific row centered, pass{' '}
        <code>{'initialScrollOffset={height => rowCenter - height / 2}'}</code>. The first positive viewport height
        supplies the argument. A queued scroll command takes precedence. Consecutive <code>scrollToIndex</code> calls
        use the pending target, while the snapshot still describes the last frame.
      </p>

      <p>
        For custom windowing beyond layout precision, use <code>{'scrollContent={{ height, origin }}'}</code> on a
        canvas ScrollArea. Supply the full logical height and place each mounted row at its logical top minus the window
        origin. The painter subtracts the scroll offset from the origin before adding local positions. Automatic mode
        uses canvas for these windows; explicit native mode is unsupported.
      </p>

      <p>
        For multiple selections, pass <code>isItemSelected</code> to mark each option and set{' '}
        <code>state.selected</code> in the renderer. Keep selection in application state. <code>selectedKey</code> still
        chooses the initial tab stop. Return true from <code>onItemKeyDown(event, item, index)</code> to consume a key,
        or false to keep built-in navigation.
      </p>

      <p>
        Listbox options contain visual content. Put independent buttons, checkboxes and editors outside options;
        interactive grids require a different collection contract. The lower-level <code>createScrollHandle</code>{' '}
        provides viewport/offset observation for custom compositions.
      </p>

      <h3>Rows measured by Yoga</h3>

      <p>
        Use <code>VirtualFlow</code> for reading content. The browser accessibility tree and portable semantic nodes
        expose <code>list</code> and <code>listitem</code> roles with position and total count on mounted items, not
        selectable options. The macOS host does not yet map these roles or collection metadata. Rows can contain
        independent controls. Keep stable keys and provide positive estimates in CSS pixels. Yoga replaces estimates
        before paint and keeps the first visible key at its local offset. Width and text scale changes invalidate cached
        heights.
      </p>
      <Code title="Measured reading list">{`const [flow] = useState(createVirtualFlowHandle);
return <VirtualFlow label="Transcript" items={entries} handle={flow}
  getItemKey={entryKey} estimateItemHeight={72} gap={8}
  initialIndex={bookmark} initialAlignment="center"
  style={{ flex: 1 }} renderItem={entry => <Text>{entry.body}</Text>} />;`}</Code>

      <p>
        Use <code>flow.scrollToKey(key, 'start')</code> or <code>flow.scrollToIndex(index, 'center')</code> and drive
        the next frame. Overscan is in pixels and defaults to one viewport per side. Focused and pointer-held controls
        retain their rows. Browser text selection spans mounted runs only; copying the entire dataset requires
        application support.
      </p>

      <h3>Keep long text as UTF-8 rows</h3>

      <p>
        For a chapter or log,{' '}
        <a href="/api/#createDocument">
          <code>createDocument</code>
        </a>{' '}
        owns bytes and a typed row index. Use <code>text(row)</code> to decode on demand or <code>rowBytes(row)</code>{' '}
        to estimate size without decoding. Strings can take less space, especially for text that a JavaScript engine
        stores as one or two bytes per character.
      </p>

      <Code title="Read a complete log">{`import { createDocument } from 'ludic-canvas/core';

const log = createDocument(['Ready']);
log.append(['Loading', 'Done']);
log.replace(1, 1, ['Loaded']);
const { version, length } = log;
const report = log.slice(
  { row: 0, offset: 0, version },
  { row: length, offset: 0, version },
);
log.dispose();`}</Code>

      <p>
        Pass strings or <code>{'{ bytes, ends }'}</code> to each write. The store copies the bytes. Ends are cumulative,
        exclusive byte offsets, repeated for empty rows and finishing at the byte length. Invalid ends or row ranges
        throw <code>RangeError</code> before editing. Malformed UTF-8 and lone surrogates become U+FFFD on read. Small
        writes share chunks of up to 32 KB. Unused chunks are released, and a chunk is repacked when less than half of
        what was written to it is still in use. <code>byteLength</code> counts what was written to the retained chunks,
        including gaps, but neither the index nor room reserved for the next small write.
      </p>

      <p>
        Rows start at zero. To insert, replace zero rows; to remove, pass an empty array. Each nonempty edit advances{' '}
        <code>version</code> once. For a single row use{' '}
        <code>{'useSyncExternalStore(log.subscribe, () => log.rowId(row))'}</code>. IDs follow surviving rows, change on
        replacement and return zero for missing rows. If a subscriber throws, the write stands, the others are told, and
        the first error is thrown to the writer. Disposal clears storage, notifies subscribers once and rejects writes.
      </p>

      <p>
        <a href="/api/#DocText">
          <code>DocText</code>
        </a>{' '}
        does this for you. It takes the props of <code>Text</code> except its children and spans, and holds the row's
        string only while it is mounted. An edit renders it again if it replaces that row or moves another one there.
        Its parent can render it again too, as with any component, which does not decode the row again. In a{' '}
        <code>VirtualFlow</code>, use row IDs as keys:
      </p>

      <Code title="Show a document">{`import { useMemo, useSyncExternalStore } from 'react';
import { DocText, VirtualFlow, type TextDocument } from 'ludic-canvas/core';

function Log({ log }: { log: TextDocument }) {
  const version = useSyncExternalStore(log.subscribe, () => log.version);
  const { length } = log;
  const rows = useMemo(() => Array.from({ length }, (_, i) => i), [length, version]);
  return (
    <VirtualFlow
      label="Log"
      items={rows}
      getItemKey={(row) => log.rowId(row)}
      estimateItemHeight={24}
      style={{ flex: 1 }}
      renderItem={(row) => <DocText document={log} row={row} />}
    />
  );
}`}</Code>

      <p>
        Selection by the browser reaches mounted rows only. To copy all of it, offer a command that uses{' '}
        <code>slice</code>.
      </p>

      <p>
        <code>slice</code> joins rows with LF and excludes the end position. Offsets count UTF-8 bytes, clamp to the row
        end and round back to a character boundary. Both <code>slice</code> and <code>map</code> translate positions
        through the last 256 edits. Earlier rows stay put, removed rows map to the start of the edit and following rows
        shift, including rows at an insertion point. A future or expired version throws <code>RangeError</code>; refresh
        long-lived positions regularly.
      </p>

      <p>
        Try <a href="/play/?example=kestrel-survey">Kestrel Survey</a> → Collection → Regional archive: 4,000 records,
        custom row layouts, two font families and responsive sizing, inside the existing 3D game loop. The three live
        mission samples remain a short ordinary list.
      </p>
      <p>
        The <a href="/performance/">performance lab</a> compares matched 400/4,000-item collections and a 40,000-item
        windowed probe. Read the{' '}
        <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/VIRTUALIZATION.md">
          full collection contract
        </a>{' '}
        and <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/PERFORMANCE.md">measurement limits</a>
        . Browser tests do not replace physical-device and screen-reader qualification.
      </p>
    </>
  );
}
