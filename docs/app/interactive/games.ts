export interface Game {
  id: string;
  title: string;
  /** The game alone, for a frame. */
  src: string;
  page: string;
  renderer: string;
  kind: string;
  summary: string;
  image: { src: string; width: number; height: number };
}
export const games: [Game, ...Game[]] = [
  {
    id: 'orbital-relay',
    title: 'Orbital Relay',
    src: '/play/orbital-relay/?embed=1',
    page: '/play/orbital-relay/',
    renderer: 'Canvas 2D world + WebGL UI',
    kind: '2D / SPACE COURIER',
    summary: 'Collect cargo. Cross the debris belt. Find your way home.',
    image: { src: '/examples/orbital-relay.png', width: 1710, height: 834 },
  },
  {
    id: 'kestrel-survey',
    title: 'Kestrel Survey',
    src: '/3d/?embed=1',
    page: '/3d/',
    renderer: 'Three.js world + WebGL UI',
    kind: '3D / FIELD EXPLORATION',
    summary: 'Pilot a rover. Read the terrain. Bring three samples back.',
    image: { src: '/examples/kestrel-survey.png', width: 1214, height: 760 },
  },
];

/** The game on the home page. */
export const relay = { src: games[0].src, title: 'Orbital Relay: a playable Ludic Canvas mini game' };
