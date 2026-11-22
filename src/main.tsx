import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { useGameStore } from './store/gameStore';
import { cacheStats } from './scene/modelPreload';
import './styles.css';

useGameStore.getState().initFromSave();

// 🧪 sonda de QA (só DEV): a régua do orçamento de malhas (scene/modelPreload)
// e a loja na mão do console — as sondas playwright leem daqui (ver qa/)
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__qa = {
    cacheStats,
    store: useGameStore,
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// PWA: registra o Service Worker SÓ em produção — SW no dev serviria módulos
// velhos (a armadilha do transform obsoleto; o QA sonda o dev server). O SW é
// o que torna o jogo instalável e jogável offline (ver public/sw.js).
if (!import.meta.env.DEV && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* sem SW o jogo segue jogável online; nada a fazer */
    });
  });
}
