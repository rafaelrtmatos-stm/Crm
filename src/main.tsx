import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import AppRoot from './AppRoot';
import './index.css';
import { acompanharTelaVisivel } from './lib/telaVisivel';
import { instalarPuxarParaAtualizar } from './lib/puxarParaAtualizar';

// Teclado do celular não esconde o topo da conversa (src/lib/telaVisivel.ts)
acompanharTelaVisivel();
// Puxar para baixo atualiza o app no celular (só no app instalado na tela inicial)
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', instalarPuxarParaAtualizar);
else instalarPuxarParaAtualizar();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppRoot />
  </StrictMode>,
);
