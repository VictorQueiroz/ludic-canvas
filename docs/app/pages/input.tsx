export function Input() {
  return (
    <>
      <h1>Map and sidebar input</h1>
      <p>
        Scroll over a map to zoom. Scroll over its sidebar to browse waypoints. The map stays still even when the list
        reaches its end. Use Reset zoom to return to the starting view.
      </p>

      <section>
        <h2>Wheel inside the UI tree</h2>
        <div id="map-ui" className="map-example" data-island="" />
        <output id="zoom-ui" aria-live="polite">
          Loading…
        </output>
      </section>
      <section>
        <h2>External camera controls</h2>
        <div id="map-external" className="map-example" data-island="" />
        <output id="zoom-external" aria-live="polite">
          Loading…
        </output>
      </section>

      <p>
        <a href="/guide/#world-input">Read the input integration guide</a> ·{' '}
        <a href="https://github.com/VictorQueiroz/ludic-canvas/tree/main/examples/input-routing">
          View the example source
        </a>
      </p>
    </>
  );
}
