import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from './primitives.ts';
import type { ViewStyle } from './runtime/types.ts';

export interface NavigationSplitViewProps {
  sidebar: ReactNode;
  children: ReactNode;
  /** Initial width in logical pixels. Changing it resets the drag adjustment. */
  sidebarWidth: number;
  dividerLabel?: string;
  /** Stack the sidebar at this height when a narrow window cannot fit both columns. */
  stackedHeight?: number;
  trailing?: boolean;
  dividerColor?: ViewStyle['background'];
  detailColor?: ViewStyle['background'];
  sidebarColor?: ViewStyle['background'];
}

/** Two panes share a layout, with a draggable divider between them. */
export function NavigationSplitView({
  sidebar,
  children,
  sidebarWidth,
  stackedHeight,
  trailing = false,
  dividerLabel = 'Sidebar width',
  dividerColor,
  detailColor,
  sidebarColor,
}: NavigationSplitViewProps) {
  if (
    !Number.isFinite(sidebarWidth) ||
    sidebarWidth < 0 ||
    (stackedHeight !== undefined && (!Number.isFinite(stackedHeight) || stackedHeight <= 0))
  )
    throw new RangeError('Expected a nonnegative sidebar width and a positive stacked height');
  const [width, setWidth] = useState(sidebarWidth);
  const [available, setAvailable] = useState<number>();
  const maximum = available !== undefined ? Math.max(0, Math.min(available * 0.55, 480)) : sidebarWidth;
  const minimum = Math.min(130, maximum);
  const extent = Math.min(maximum, Math.max(minimum, width));
  const drag = useRef<{ x: number; width: number; scale: number } | null>(null);
  useEffect(() => {
    setWidth(sidebarWidth);
  }, [sidebarWidth]);
  useEffect(() => {
    drag.current = null;
  }, [trailing, stackedHeight, sidebarWidth]);
  const handle = !stackedHeight && available !== 0 && (
    <View
      role="slider"
      focusable
      label={dividerLabel}
      valueNow={extent}
      valueMin={minimum}
      valueMax={maximum}
      orientation="horizontal"
      onKeyDown={(event) => {
        const sign = trailing ? -1 : 1;
        const delta = event.key === 'ArrowLeft' ? -sign : event.key === 'ArrowRight' ? sign : 0;
        if (event.key === 'Home') setWidth(minimum);
        else if (event.key === 'End') setWidth(maximum);
        else if (delta) setWidth(Math.min(maximum, Math.max(minimum, extent + delta * 10)));
        else return;
        event.preventDefault();
      }}
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        width: 7,
        ...(trailing ? { right: extent - 3 } : { left: extent - 3 }),
      }}
      onPointerDown={(event) => {
        if (event.button === 0) {
          event.preventDefault();
          drag.current = { x: event.x, width: extent, scale: event.scaleX ?? 1 };
        }
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        // Pointer moves can span commits without a paint. Use one fixed grab origin.
        const delta = ((event.x - drag.current.x) / drag.current.scale) * (trailing ? -1 : 1);
        setWidth(Math.min(maximum, Math.max(minimum, drag.current.width + delta)));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    />
  );
  const navigation = (
    <View
      key="navigation"
      style={{
        background: sidebarColor,
        width: stackedHeight ? '100%' : extent,
        height: stackedHeight,
        flexShrink: stackedHeight ? 1 : 0,
        overflow: 'hidden',
        minHeight: 0,
      }}
    >
      {sidebar}
    </View>
  );
  const detail = (
    <View key="detail" style={{ background: detailColor, flexGrow: 1, flexBasis: 0, minWidth: 0, minHeight: 0 }}>
      {children}
    </View>
  );
  return (
    <View
      role="region"
      onLayout={(box) => {
        if (!box.width) drag.current = null;
        setAvailable(box.width);
      }}
      style={{
        flexDirection: stackedHeight ? 'column' : 'row',
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minHeight: 0,
        minWidth: 0,
        overflow: 'hidden',
        gap: 1,
        background: dividerColor,
      }}
    >
      {trailing ? detail : navigation}
      {trailing ? navigation : detail}
      {/* Center the hit target on the gap, outside either pane's clip. */}
      {handle}
    </View>
  );
}
