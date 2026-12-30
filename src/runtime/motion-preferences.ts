import type { PlatformMotion } from './types.ts';

function snapshot(motion: PlatformMotion): PlatformMotion {
  const scale = motion.animationScale ?? 1;
  return {
    ...motion,
    curve: [...motion.curve],
    ...(motion.spring && { spring: { ...motion.spring } }),
    animationScale: Number.isFinite(scale) && scale >= 0 ? scale : 1,
  };
}

/** Root-local policy. A timing preset must not silently undo a host accessibility request. */
export class MotionPreferences {
  #app?: PlatformMotion;
  #host?: PlatformMotion;
  override?: boolean;
  browserReduced = false;

  setMotion(motion: PlatformMotion) {
    this.#app = snapshot(motion);
  }
  setHostMotion(motion: PlatformMotion) {
    this.#host = snapshot(motion);
  }
  get motion() {
    // A zero scale disables even animations allowed under reduced motion.
    if (this.#host?.animationScale === 0) return this.#host;
    return this.#app ?? this.#host;
  }
  get reducedMotion() {
    return (
      this.#host?.animationScale === 0 ||
      this.#app?.animationScale === 0 ||
      (this.override ?? (this.browserReduced || !!this.#host?.reducedMotion || !!this.#app?.reducedMotion))
    );
  }
}
