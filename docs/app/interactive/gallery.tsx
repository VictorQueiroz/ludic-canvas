import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { present } from '../../../src/present.ts';
import { docsShown } from '../../canvas/index.ts';
import { games, type Game } from './games.ts';

const navigated = new EventTarget();
const subscribe = (changed: () => void) => {
  navigated.addEventListener('change', changed);
  window.addEventListener('popstate', changed);
  return () => {
    navigated.removeEventListener('change', changed);
    window.removeEventListener('popstate', changed);
  };
};
const requested = () => new URLSearchParams(location.search).get('example');
function navigate({ id }: Game) {
  const url = new URL(location.href);
  url.searchParams.set('example', id);
  history.pushState(null, '', url);
  navigated.dispatchEvent(new Event('change'));
}

/** The games, one of which runs beside them. The address names it. */
export function Gallery() {
  const viewer = useRef<HTMLElement>(null);
  const picker = useRef<HTMLElement>(null);
  const id = useSyncExternalStore(subscribe, requested, () => null);
  const game = games.find((candidate) => candidate.id === id) ?? games[0];
  const [player, setPlayer] = useState<{ game: Game; name: string }>();

  useEffect(() => {
    // The notes follow this part of the page and need no script of their own.
    for (const note of document.querySelectorAll<HTMLElement>('[data-integration]'))
      note.hidden = note.dataset.integration !== game.id;
    const reveals = requested() === game.id && matchMedia('(max-width: 1100px)').matches;
    // A restored card-click offset would override the reveal after popstate
    // and hide the iframe. Leave desktop and unselected entries to the browser.
    history.scrollRestoration = reveals ? 'manual' : 'auto';
    let current = true;
    const images = [...present(picker.current, 'game picker').querySelectorAll('img')];
    Promise.all([docsShown(), document.fonts.ready, ...images.map((image) => image.decode().catch(() => undefined))])
      .then(() => {
        if (!current) return;
        if (reveals) {
          // Reveal against settled gallery dimensions before starting the game.
          // The document already reserves anchor padding. Position relative to
          // the actual sticky header instead of adding both offsets.
          const top = present(document.querySelector('header'), 'header').getBoundingClientRect().bottom + 12;
          const offset = present(viewer.current, 'example viewer').getBoundingClientRect().top - top;
          window.scrollBy({ top: offset, behavior: 'instant' });
        }
        // A fresh browsing-context name prevents an old blank history entry
        // from being matched to this newly created scene on a parent reload.
        setPlayer({ game, name: `ludic-${game.id}-${crypto.randomUUID()}` });
      })
      .catch(console.error);
    return () => {
      current = false;
    };
  }, [game]);

  return (
    <>
      <nav ref={picker} className="game-picker" aria-label="Choose a playable example">
        {games.map((card) => (
          <button
            key={card.id}
            className="game-card"
            type="button"
            aria-pressed={card === game}
            aria-controls="selected-example"
            onClick={() => {
              if (card !== game) navigate(card);
            }}
          >
            <span className="game-thumbnail">
              <img {...card.image} alt="" />
              <span className="game-kind">{card.kind}</span>
            </span>
            <span className="game-card-copy">
              <strong>{card.title}</strong>
              <span>{card.summary}</span>
              <span className="game-card-action">
                Select example <span aria-hidden="true">→</span>
              </span>
            </span>
          </button>
        ))}
        <p className="game-picker-note">Switching examples starts a new session.</p>
      </nav>
      <section ref={viewer} className="example-viewer" aria-labelledby="selected-example">
        <div className="example-viewer-heading">
          <div>
            <p id="selected-renderer" className="eyebrow">
              {game.renderer}
            </p>
            <h2 id="selected-example">{game.title}</h2>
          </div>
          <a id="open-example" className="text-link" href={game.page} target="_blank" rel="noopener">
            Open separately <span aria-hidden="true">↗</span>
          </a>
        </div>
        {/* A fresh frame loads its declared URL as its initial document. This
            avoids blank-frame restoration on reload and extra child history. */}
        <iframe
          key={player?.name}
          id="example-player"
          name={player?.name}
          src={player?.game.src}
          data-example={game.id}
          title={`Play ${game.title}`}
          allow="fullscreen"
          allowFullScreen
        />
        <p id="example-announcement" className="example-announcement" role="status" aria-live="polite">
          {`${game.title} selected.`}
        </p>
      </section>
    </>
  );
}
