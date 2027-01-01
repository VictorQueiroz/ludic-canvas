export function Layout() {
  return (
    <>
      <p>
        Layout follows Yoga flexbox, rather than browser CSS. Dimensions accept numbers in CSS pixels, percentage
        strings and <code>'auto'</code>. Supported properties include flex direction, alignment, wrapping, grow/shrink,
        absolute positioning, min/max size, margin, padding and gap. The default direction is a column. See{' '}
        <a href="/api/#LayoutStyle">LayoutStyle</a> for the complete supported surface.
      </p>
      <p>
        Colors currently accept hexadecimal strings (<code>#rgb</code>, <code>#rrggbb</code>, <code>#rrggbbaa</code>)
        and <code>rgb()</code>/<code>rgba()</code>. Named colors and CSS variables are not supported. Text style is set
        on each Text node and does not inherit from View. There is no browser cascade.
      </p>
      <p>
        Use <code>overflow: 'hidden'</code> for rectangular scissor clipping and <code>overflow: 'scroll'</code> for
        vertical wheel/touch scrolling. Border radius rounds a node's own background and images; child clipping remains
        rectangular. Scale and translation propagate through descendants; visual transforms do not reflow Yoga layout.
        Clips remain axis-aligned. <code>zIndex</code> controls sibling paint order.
      </p>
      <p>
        <code>onLayout</code> is queued after layout and reports the local box in CSS pixels. Avoid feedback loops that
        continuously resize the same node. <code>transition</code> and <code>enter</code> durations are milliseconds;
        line animation speed uses pixels per second. To animate translation separately from other changes, use{' '}
        <code>{"transition={{ translateX: { duration: 160, curve: 'linear' }, opacity: 'platform' }}"}</code>. Omitted
        channels change immediately. The painter supports opacity, translation, uniform scale, border radius,
        background, border color, text color, tint, fill and image mix. Use scalar keyframes for numbers and RGBA
        keyframes for colors. A mismatched channel changes immediately. Set the root <code>motion</code> option to
        customize the platform duration, curve, spring and animation scale. A scale of zero disables transitions and
        entry animations.
      </p>
    </>
  );
}
