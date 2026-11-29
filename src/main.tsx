import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './ui/App';

createRoot(document.getElementById('root')!).render(<App />);

// Ganchos de depuración/automatización (solo con NEON_DEBUG=1)
if (new URLSearchParams(location.search).has('debug')) {
  void Promise.all([import('./core/store'), import('./core/media'), import('./engine/player')]).then(([store, media, pl]) => {
    Object.assign(window, {
      __neon: {
        store: store.useStore, media, player: pl.player,
        exportProject: (...a: Parameters<typeof import('./engine/export').exportProject>) => import('./engine/export').then((m) => m.exportProject(...a)),
      },
    });
  });
}
