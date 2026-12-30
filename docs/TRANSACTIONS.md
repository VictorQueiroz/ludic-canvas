# Animation transactions

Call `withAnimation({ duration: 240, curve: 'linear' }, () => setExpanded(true))`
from an event handler to flush synchronous React updates and animate the
changed paint properties. It returns the callback result. The transaction
does not cover a timer, a deferred render or a later promise continuation.

A node can override the transaction for one property, e.g.
`transition={{ opacity: 0 }}` while translation animates. An update to the
same property before the next frame replaces the pending timing. Other
properties keep their own timing. Layout dimensions are not interpolated.
