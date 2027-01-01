import { useEffect, useState } from 'react';
import { docsShown } from '../../canvas/index.ts';

/** A game in the page. It shares the page's thread and draws every frame, so it starts after the page is shown. */
export function GameFrame({ src, title }: { src: string; title: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let current = true;
    docsShown()
      .then(() => {
        if (current) setReady(true);
      })
      .catch(console.error);
    return () => {
      current = false;
    };
  }, []);
  // A fresh frame loads its URL as its first document and adds no history entry.
  return <iframe key={String(ready)} src={ready ? src : undefined} title={title} loading="lazy" />;
}
