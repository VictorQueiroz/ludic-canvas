import { DemoShell } from './app/interactive/demo-shell.tsx';
import { GameFrame } from './app/interactive/game-frame.tsx';
import { hydrate } from './app/interactive/hydrate.ts';
import { relay } from './app/interactive/games.ts';
import { docsShown } from './canvas/index.ts';
import { mountStudy } from './study.ts';

hydrate('.game-embed', <GameFrame {...relay} />);
hydrate('.demo-shell', <DemoShell />);
await docsShown();
mountStudy();
