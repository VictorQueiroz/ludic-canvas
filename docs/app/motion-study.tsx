/** The study's canvas and controls. `docs/study.ts` shows them once it can draw. */
export function MotionStudy() {
  return (
    <figure className="motion-study" hidden>
      <canvas
        id="motion-study"
        width="768"
        height="672"
        role="img"
        aria-label="A ring of thin blades folds into a wave and a trefoil knot."
      />
      <figcaption>
        <div>
          Motion study <span>256 layers</span>
        </div>
        <div role="group" aria-label="Motion controls">
          <button data-pose="0">Orbit</button>
          <button data-pose="1">Wave</button>
          <button data-pose="2">Knot</button>
          <button data-play="">Play motion</button>
        </div>
      </figcaption>
    </figure>
  );
}
