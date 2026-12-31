# Virtual collections

## Fixed-height collections

`VirtualList` owns a vertical scrolling region and mounts only the viewport, two overscan
rows on each side by default, and retained interaction targets. Its range math is
constant-time. Initial key validation/indexing is linear in the collection size;
keep the items array and key function stable between actual data changes.

Browser-native presentation also prepares the bounded canvas-tile range before
painting. Its mounted window includes that raster overscan plus the requested
row overscan; it remains independent of total collection size. `scrollMode`
supports the same auto/canvas/native selection as ScrollArea. Set canvas mode
when reproducing historical canvas-only node-count or timing baselines.

```tsx
const [inventory] = useState(createVirtualListHandle);
return (
  <VirtualList
    label="Inventory"
    items={items}
    getItemKey={itemKey}
    getItemLabel={(item) => item.name}
    itemHeight={48}
    gap={4}
    contentPadding={12}
    handle={inventory}
    style={{ flex: 1 }}
    rowStyle={{ background: '#203347', paddingX: 8 }}
    onItemPress={(item) => inspectItem(item.id)}
    renderItem={(item) => <Text>{item.name}</Text>}
  />
);
```

Use string or finite numeric keys that identify the item across insertions and
reordering. Duplicate keys are rejected. Persistent selection, expansion, edits
and game state belong in the application, not in rows that may unmount.

`inventory.scrollToIndex(index, alignment)` supports `auto`, `start`, `center` and
`end`. It returns false before layout, after unmount and for an invalid index.
Its command takes effect in the next application frame. The renderer synchronizes
the React window and lays out its newly mounted nodes before painting that frame;
there is no additional component animation loop. `inventory.scroll` exposes the
same observation contract as an ordinary ScrollArea.

`itemHeight`, `gap` and `contentPadding` are local CSS pixels. Use `contentPadding`
instead of outer style padding; the component owns outer padding/gaps, row
placement and height. Row styles may customize content layout and appearance.
Changing the height is explicit: when text scale, localization or content requires
taller rows, supply a suitable new `itemHeight`. Variable-height measurement,
grids, trees and automatic font-driven sizing are outside this first contract.

The implementation uses a small internal fixed-height range calculation and the
root-local scroll store. The native browser adapter measures its own DOM scroll
extent; it adds no external DOM virtualizer dependency.
This keeps manual engine frames, Yoga geometry and root ownership in one contract.

### Focus, selection and semantics

This first component is a single-select listbox. Options may contain complex visual
layouts; place independent buttons, checkboxes and text editors outside options.
Use the lower-level scroll handle when designing a different interaction pattern.
This boundary follows the [WAI-ARIA listbox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/).

`selectedKey` is application-owned. `onItemPress` handles Enter, Space or pointer
activation; update selection there. Arrow keys, Home/End, PageUp/PageDown and
prefix search move focus without automatically changing selection. `ui.navigate`
routes vertical gamepad navigation through logical items and skips disabled items.
`isItemDisabled` determines availability. There is one Tab stop, with position and
total-size metadata on mounted options. `VirtualItemState` supplies active,
selected and disabled values to row rendering and optional row style functions.

`handle.focusIndex(index)` and `focusKey(key)` return a Promise that resolves after
an application frame has scrolled, mounted and focused the target. Do not wait for
the Promise before driving a manually stopped root's next frame. Requests resolve
false for unavailable/disabled targets, modal rejection, supersession, removal or
teardown. `root.focus(id)` retains its existing mounted-node contract.

Active, pending-focus and pointer targets can retain at most three extra rows.
The last active row stays mounted while a modal owns focus so it can receive focus
on return. A failed request does not replace that return target. Item state and
focus follow stable keys during reorder; deleting the focused item chooses a
nearby enabled replacement. A surviving viewport anchor keeps its key and local
offset through data and explicit row-height changes. The library indexes item
metadata, so application data/index memory remains linear in item count.

Browser contracts cover these behaviors; actual screen-reader and physical-mobile
qualification remains recorded separately in [QUALIFICATION_RESULTS.md](QUALIFICATION_RESULTS.md).

## Measured reading content

Use `VirtualFlow` for articles, transcripts or logs. It is a vertical **list**, not a
listbox. The browser accessibility tree and portable semantic nodes expose
`list` and `listitem` roles, with the one-based position and total count on each
mounted item. The macOS host does not yet map these roles or collection metadata.
Buttons and editors inside rows own their focus and interaction. A focused or
pointer-held descendant keeps its row mounted while its key survives. There is
no selection model, roving tab stop or navigation through unmounted controls.

```tsx
const [flow] = useState(createVirtualFlowHandle);
return (
  <VirtualFlow
    label="Transcript"
    handle={flow}
    items={entries}
    getItemKey={entryKey}
    estimateItemHeight={72}
    gap={8}
    contentPadding={12}
    initialIndex={bookmark}
    initialAlignment="center"
    keyboardScroll
    style={{ flex: 1 }}
    renderItem={(entry) => <Text>{entry.body}</Text>}
  />
);
```

Give the viewport a constrained height. Use in-flow content with intrinsic
height, not a percentage of its row or only absolutely positioned children.
Estimates are positive CSS pixels or a function of (item, index). Use realistic
estimates: a very poor guess can require extra mounts and layout passes. Gap,
padding and overscan are nonnegative CSS pixels. Overscan defaults to one
viewport on each side, in addition to native raster coverage.

Use immutable arrays and stable, unique string or finite number keys. Building
the key index and pitch sums takes linear time and space. Each measurement,
offset and range lookup takes logarithmic time. The extent is provisional:
Yoga replaces estimates for mounted keys before paint. A width, padding or
text-scale change discards cached heights and remeasures mounted rows.
Offscreen content edits with the same key retain their last height until
remount. Keep persistent state outside the window.

The first visible key and its local pixel offset anchor the viewport, including
during scrolling. In a gap the following row anchors. If the key disappears,
the nearest surviving neighbor is preferred, with ties going forward. Scroll
bounds still clamp the result. This preserves a row position, not a particular
word after reflow. Browser rounding, native extent limits and ordinary
ScrollArea eligibility rules still apply. Keep driving frames during native
scrolling. Unstable layouts can exhaust the bounded pre-paint settlement loop.

`flow.scrollToIndex(index, align)` and `flow.scrollToKey(key, align)` return false
without a laid-out positive viewport or for missing targets. Otherwise drive
the next frame to mount, measure and align the target. Alignment defaults to
`auto` (reveal); `start`, `center` and `end` are explicit. A valid zero-based
`initialIndex` uses `initialAlignment` (default `start`) on the first positive
viewport instead of `initialScrollOffset`. A queued pixel command wins.
`flow.scroll` is a normal ScrollHandle. Use one handle per mounted flow.

[Browser text selection](TEXT_SELECTION.md) can span mounted selectable Text
runs only. Scrolling endpoints out of the window can lose the range. Select
all and copy do not materialize missing rows. For a complete transcript,
provide an application action that copies the original data.
