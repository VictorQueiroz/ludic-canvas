import { present } from '../../src/present.ts';
import { docsShown } from '../canvas/index.ts';
const query = new URLSearchParams(location.search);
if (query.get('embed') === '1') {
  // Preserve embeds created before /play/ became the gallery.
  location.replace('/play/orbital-relay/?embed=1');
} else {
  const cards = [...document.querySelectorAll<HTMLButtonElement>('[data-game]')];
  let player = present(document.querySelector<HTMLIFrameElement>('#example-player'), '#example-player');
  const viewer = present(document.querySelector<HTMLElement>('.example-viewer'), '.example-viewer');
  const title = present(document.querySelector<HTMLElement>('#selected-example'), '#selected-example');
  const renderer = present(document.querySelector<HTMLElement>('#selected-renderer'), '#selected-renderer');
  const open = present(document.querySelector<HTMLAnchorElement>('#open-example'), '#open-example');
  const announcement = present(document.querySelector<HTMLElement>('#example-announcement'), '#example-announcement');
  const notes = [...document.querySelectorAll<HTMLElement>('[data-integration]')];
  const galleryReady = Promise.all([
    docsShown(),
    document.fonts.ready,
    ...[...document.querySelectorAll<HTMLImageElement>('.game-thumbnail img')].map((image) =>
      image.decode().catch(() => undefined),
    ),
  ]);
  const stacked = matchMedia('(max-width: 1100px)');
  let selected = '';
  let selection = 0;
  const select = (id: string | null, navigate: boolean) => {
    const requested = cards.find((item) => item.dataset.game === id);
    const card = requested ?? present(cards[0], 'game card');
    const game = present(card.dataset.game, 'game');
    if (game === selected) return;
    selected = game;
    const revision = ++selection;
    cards.forEach((item) => item.setAttribute('aria-pressed', String(item === card)));
    notes.forEach((item) => {
      item.hidden = item.dataset.integration !== game;
    });
    title.textContent = present(card.dataset.title, 'title');
    renderer.textContent = present(card.dataset.renderer, 'renderer');
    open.href = present(card.dataset.page, 'page');
    player.title = `Play ${card.dataset.title}`;
    player.dataset.example = game;
    galleryReady
      .then(() => {
        if (revision !== selection) return;
        if (requested && stacked.matches) {
          // Reveal against settled gallery dimensions before starting the game.
          // The document already reserves anchor padding. Position relative to
          // the actual sticky header instead of adding both offsets.
          const top = present(document.querySelector('header'), 'header').getBoundingClientRect().bottom + 12;
          window.scrollBy({ top: viewer.getBoundingClientRect().top - top, behavior: 'instant' });
        }
        // A fresh frame loads its declared URL as its initial document. This
        // avoids blank-frame restoration on reload and extra child history.
        const next = player.cloneNode(false) as HTMLIFrameElement;
        // A fresh browsing-context name prevents an old blank history entry
        // from being matched to this newly created scene on a parent reload.
        next.name = `ludic-${game}-${crypto.randomUUID()}`;
        next.src = present(card.dataset.src, 'src');
        player.replaceWith(next);
        player = next;
      })
      .catch(console.error);
    announcement.textContent = `${card.dataset.title} selected.`;
    if (navigate) {
      const url = new URL(location.href);
      url.searchParams.set('example', game);
      history.pushState(null, '', url);
    }
    // A restored card-click offset would override the reveal after popstate
    // and hide the iframe. Leave desktop and unselected entries to the browser.
    history.scrollRestoration = requested && stacked.matches ? 'manual' : 'auto';
  };
  cards.forEach((card) => card.addEventListener('click', () => select(present(card.dataset.game, 'game'), true)));
  window.addEventListener('popstate', () => select(new URLSearchParams(location.search).get('example'), false));
  select(query.get('example'), false);
}
