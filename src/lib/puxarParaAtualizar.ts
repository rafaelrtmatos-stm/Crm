// "Puxar para atualizar" no celular (app instalado na tela inicial não tem o gesto do navegador).
// Arrastar para baixo, com a tela já no topo, mostra uma bolinha; soltando depois da marca, recarrega o app.
// Não atrapalha a rolagem: só começa se TODA a área rolável sob o dedo já estiver no topo, se o
// movimento for claramente para baixo, e nunca em campos de texto, no mapa/arrastar de cards (data-sem-puxar)
// ou com janela aberta (role="dialog").

const LIMITE_PX = 90;   // quanto puxar para valer
const MAXIMO_PX = 140;  // até onde a bolinha desce

function ehAppInstalado() {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
}

function rolagemNoTopo(el: Element | null): boolean {
  let atual: Element | null = el;
  while (atual && atual !== document.documentElement) {
    const st = getComputedStyle(atual);
    const rola = /(auto|scroll)/.test(st.overflowY) && atual.scrollHeight > atual.clientHeight + 1;
    if (rola && atual.scrollTop > 0) return false;
    atual = atual.parentElement;
  }
  return (document.scrollingElement?.scrollTop || 0) <= 0;
}

export function instalarPuxarParaAtualizar() {
  if (typeof window === 'undefined' || !('ontouchstart' in window) || !ehAppInstalado()) return;

  const bolinha = document.createElement('div');
  bolinha.setAttribute('aria-hidden', 'true');
  bolinha.style.cssText = [
    'position:fixed', 'left:50%', 'top:0', 'z-index:9999', 'width:40px', 'height:40px', 'margin-left:-20px',
    'border-radius:50%', 'background:#0f172a', 'border:1px solid rgba(255,255,255,.15)',
    'box-shadow:0 6px 20px rgba(0,0,0,.45)', 'display:flex', 'align-items:center', 'justify-content:center',
    'color:#fff', 'font:700 18px system-ui', 'opacity:0', 'pointer-events:none',
    'transform:translateY(-60px)', 'transition:opacity .15s',
  ].join(';');
  bolinha.textContent = '↻';
  document.body.appendChild(bolinha);

  let inicioY = 0, inicioX = 0, puxando = false, candidato = false, distancia = 0;

  const mostrar = (d: number) => {
    const y = Math.min(d, MAXIMO_PX);
    const passou = d >= LIMITE_PX;
    bolinha.style.opacity = String(Math.min(1, d / 40));
    bolinha.style.transform = `translateY(${y - 20}px) rotate(${y * 3}deg)`;
    bolinha.style.background = passou ? '#10b981' : '#0f172a';
  };
  const esconder = () => {
    bolinha.style.transition = 'opacity .15s, transform .2s';
    bolinha.style.opacity = '0';
    bolinha.style.transform = 'translateY(-60px)';
    setTimeout(() => { bolinha.style.transition = 'opacity .15s'; }, 220);
  };

  document.addEventListener('touchstart', (e) => {
    puxando = false; candidato = false; distancia = 0;
    if (e.touches.length !== 1) return;
    const alvo = e.target as Element;
    if (alvo.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [data-sem-puxar], [aria-roledescription="sortable"], [aria-roledescription="draggable"]')) return;
    if (!rolagemNoTopo(alvo)) return;
    candidato = true;
    inicioY = e.touches[0].clientY;
    inicioX = e.touches[0].clientX;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!candidato) return;
    const dy = e.touches[0].clientY - inicioY;
    const dx = Math.abs(e.touches[0].clientX - inicioX);
    if (!puxando) {
      if (dy < 12) { if (dy < -5 || dx > 12) candidato = false; return; }
      if (dx > dy) { candidato = false; return; } // movimento de lado (trocar foto, arrastar card)
      puxando = true;
    }
    distancia = dy * 0.6;
    mostrar(distancia);
  }, { passive: true });

  const soltar = () => {
    if (puxando && distancia >= LIMITE_PX) {
      bolinha.textContent = '…';
      setTimeout(() => window.location.reload(), 150);
      return;
    }
    if (puxando) esconder();
    puxando = false; candidato = false; distancia = 0;
  };
  document.addEventListener('touchend', soltar, { passive: true });
  document.addEventListener('touchcancel', soltar, { passive: true });
}
