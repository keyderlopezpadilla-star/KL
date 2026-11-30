import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './ui/App';

createRoot(document.getElementById('root')!).render(<App />);

// Ganchos de depuración/automatización (solo con NEON_DEBUG=1)
if (new URLSearchParams(location.search).has('debug')) {
  void Promise.all([import('./core/store'), import('./core/media'), import('./engine/player'), import('./engine/tools'), import('./core/lut'), import('./engine/export')]).then(([store, media, pl, tools, lut, exportMod]) => {
    Object.assign(window, {
      __neon: {
        store: store.useStore, media, player: pl.player, tools, lut, exportMod,
        exportProject: (...a: Parameters<typeof import('./engine/export').exportProject>) => import('./engine/export').then((m) => m.exportProject(...a)),
      },
    });
  });
}
