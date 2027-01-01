export interface Pose {
  id: number;
  x: number;
}
export interface Submission extends Pose {
  at: number;
}
export interface Picture {
  at: number;
  pose: Pose | null;
}

// Lossless 300x150 RGBA. The centroid includes fractional edge coverage.
export function decode(pixels: Uint8ClampedArray): Pose | null {
  const red = (x: number, y: number) => pixels[4 * (300 * y + x)] ?? 255;
  let mass = 0,
    moment = 0;
  for (let x = 0; x < 300; x++) {
    const weight = 1 - red(x, 50) / 255;
    mass += weight;
    moment += (x + 0.5) * weight;
  }
  if (Math.abs(mass - 16) > 0.6) return null;
  let id = -1;
  for (let i = 0; i < 1024; i++) {
    if (red(2 + 4 * (i % 64), 96 + 3 * Math.floor(i / 64)) < 128) {
      if (id >= 0) return null;
      id = i;
    }
  }
  return id < 0 ? null : { id, x: moment / mass };
}

export function match(submissions: Submission[], pictures: Picture[]) {
  const seen = new Map<number, number>();
  const delays: number[] = [];
  let duplicates = 0,
    orderErrors = 0,
    highest = -1,
    unmatched = 0;
  for (const { at, pose } of pictures) {
    const index = submissions.findIndex((s) => s.id === pose?.id && Math.abs(s.x - pose.x) <= 0.55);
    const frame = submissions[index];
    if (!frame) {
      unmatched++;
      continue;
    }
    if (index < highest) orderErrors++;
    highest = Math.max(highest, index);
    if (seen.has(frame.id)) {
      if ((submissions[index + 1]?.at ?? Infinity) <= at) duplicates++;
    } else {
      seen.set(frame.id, at);
      delays.push(at - frame.at);
    }
  }
  // Includes the current draw and never-seen submissions; not GPU queue occupancy.
  const depth = submissions.map(
    ({ at }, i) => submissions.slice(0, i + 1).filter(({ id }) => (seen.get(id) ?? Infinity) > at).length,
  );
  const lost = submissions.filter(({ id }) => !seen.has(id)).map(({ id }) => id);
  return {
    lost,
    duplicates,
    orderErrors,
    unmatched,
    delays,
    depth,
    firstPresented: seen.values().next().value ?? null,
  };
}
