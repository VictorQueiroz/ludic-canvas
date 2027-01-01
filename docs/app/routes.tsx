import type { ReactNode } from 'react';
import { sections } from './guide/index.ts';
import { Api } from './pages/api.tsx';
import { Components } from './pages/components.tsx';
import { Guide } from './pages/guide.tsx';
import { Home } from './pages/home.tsx';
import { Input } from './pages/input.tsx';
import { KestrelSurvey } from './pages/kestrel-survey.tsx';
import { NativeScroll } from './pages/native-scroll.tsx';
import { OrbitalRelay } from './pages/orbital-relay.tsx';
import { Performance } from './pages/performance.tsx';
import { Play } from './pages/play.tsx';
import { Selection } from './pages/selection.tsx';
import { readReference } from './reference.ts';

/** The entries of the main navigation. */
export type Area = 'home' | 'guide' | 'components' | 'api' | 'play' | 'performance';
export interface Route {
  /** Below the site's root. Empty, or ends with a slash. */
  path: string;
  title: string;
  content: ReactNode;
  area?: Area;
  /** Class of the main element. */
  main?: string;
  styles?: string[];
  script?: string;
  /** Takes the whole window when another page embeds it. */
  game?: boolean;
  /** The page's own contents, beside it. */
  contents?: { title: string; links: { id: string; title: string }[] };
  /** Left out of the site map. */
  unlisted?: boolean;
}

const entries = readReference();

export const routes: Route[] = [
  {
    path: '',
    title: 'React interfaces for browser games',
    content: <Home />,
    area: 'home',
    main: 'home',
    script: '/main.tsx',
  },
  {
    path: 'guide/',
    title: 'Guide',
    content: <Guide />,
    area: 'guide',
    contents: { title: 'IN THIS GUIDE', links: sections },
  },
  {
    path: 'components/',
    title: 'Components',
    content: <Components />,
    area: 'components',
    main: 'components-document',
    styles: ['/components/style.css'],
    script: '/components/main.tsx',
  },
  {
    path: 'api/',
    title: 'API reference',
    content: <Api entries={entries} />,
    area: 'api',
    contents: { title: 'PUBLIC EXPORTS', links: entries.map(({ name }) => ({ id: name, title: name })) },
  },
  {
    path: 'performance/',
    title: 'Performance',
    content: <Performance />,
    area: 'performance',
    main: 'performance-document',
    styles: ['/performance/style.css'],
    script: '/performance/main.tsx',
  },
  {
    path: 'native-scroll/',
    title: 'Native scrolling experiment',
    content: <NativeScroll />,
    area: 'performance',
    main: 'native-scroll-document',
    styles: ['/native-scroll/style.css'],
    script: '/native-scroll/main.tsx',
    unlisted: true,
  },
  {
    path: 'play/',
    title: 'Play',
    content: <Play />,
    area: 'play',
    main: 'play-document',
    styles: ['/play/gallery.css'],
    script: '/play/gallery.tsx',
  },
  {
    path: 'play/orbital-relay/',
    title: 'Orbital Relay',
    content: <OrbitalRelay />,
    area: 'play',
    main: 'game-document',
    styles: ['/play/game.css'],
    script: '/play/main.tsx',
    game: true,
  },
  {
    path: '3d/',
    title: 'Kestrel Survey',
    content: <KestrelSurvey />,
    area: 'play',
    main: 'game-document survey-document',
    styles: ['/play/game.css', '/3d/scene.css'],
    script: '/3d/main.ts',
    game: true,
  },
  { path: 'input/', title: 'Map and sidebar input', content: <Input />, script: '/input/main.ts' },
  {
    path: 'selection/',
    title: 'Text selection',
    content: <Selection />,
    area: 'guide',
    script: '/selection/main.tsx',
    unlisted: true,
  },
];
