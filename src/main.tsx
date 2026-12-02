import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import AppRoot from './AppRoot';
import './index.css';
import { acompanharTelaVisivel } from './lib/telaVisivel';

// Teclado do celular não esconde o topo da conversa (src/lib/telaVisivel.ts)
acompanharTelaVisivel();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppRoot />
  </StrictMode>,
);
