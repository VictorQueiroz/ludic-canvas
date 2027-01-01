import { Gallery } from '../app/interactive/gallery.tsx';
import { hydrate } from '../app/interactive/hydrate.ts';

// Preserve embeds created before /play/ became the gallery.
if (new URLSearchParams(location.search).get('embed') === '1') location.replace('/play/orbital-relay/?embed=1');
else hydrate('.play-layout', <Gallery />);
