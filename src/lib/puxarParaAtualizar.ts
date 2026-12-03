// "Puxar para atualizar" no celular (app instalado na tela inicial não tem o gesto do navegador).
// Arrastar para baixo, com a tela já no topo, mostra um círculo com seta; soltando depois da marca, recarrega o app.
// Não atrapalha a rolagem: só começa se TODA a área rolável sob o dedo já estiver no topo, se o
// movimento for claramente para baixo, e nunca em campos de texto, cards arrastáveis ou janelas abertas.
// Movimento suave: o desenho é feito uma vez por quadro (requestAnimationFrame) e, durante o puxão, o
// "elástico" do iPhone é segurado (preventDefault) para a tela não brigar com o círculo.

const LIMITE_PX = 70;   // quanto puxar para valer
const MAXIMO_PX = 120;  // até onde o círculo desce
const REPOUSO_PX = 64;  // onde ele fica girando enquanto recarrega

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

const SETA = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/></svg>';

export function instalarPuxarParaAtualizar() {
  if (typeof window === 'undefined' || !('ontouchstart' in window) || !ehAppInstalado()) return;
  if (document.getElementById('puxar-atualizar')) return;

  const circulo = document.createElement('div');
  circulo.id = 'puxar-atualizar';
  circulo.setAttribute('aria-hidden', 'true');
  circulo.style.cssText = [
    'position:fixed', 'left:50%', 'top:0', 'z-index:9999', 'width:38px', 'height:38px', 'margin-left:-19px',
    'border-radius:50%', 'background:#ffffff', 'color:#0f172a',
    'box-shadow:0 4px 14px rgba(0,0,0,.35)', 'display:flex', 'align-items:center', 'justify-content:center',
    'opacity:0', 'pointer-events:none', 'will-change:transform,opacity',
    'transform:translate3d(0,-50px,0)', 'transition:none',
  ].join(';');
  const icone = document.createElement('div');
  icone.style.cssText = 'display:flex;will-change:transform;transition:none';
  icone.innerHTML = SETA;
  circulo.appendChild(icone);
  document.body.appendChild(circulo);

  let inicioY = 0, inicioX = 0, puxando = false, candidato = false, distancia = 0, quadro = 0, recarregando = false;

  const desenhar = () => {
    quadro = 0;
    const y = Math.min(distancia, MAXIMO_PX);
    const progresso = Math.min(1, distancia / LIMITE_PX);
    circulo.style.opacity = String(Math.min(1, distancia / 30));
    circulo.style.transform = `translate3d(0,${y - 38}px,0) scale(${0.7 + progresso * 0.3})`;
    icone.style.transform = `rotate(${progresso * 300}deg)`;
    const passou = distancia >= LIMITE_PX;
    circulo.style.background = passou ? '#10b981' : '#ffffff';
    circulo.style.color = passou ? '#ffffff' : '#0f172a';
  };
  const agendar = () => { if (!quadro) quadro = requestAnimationFrame(desenhar); };

  const voltar = () => {
    circulo.style.transition = 'transform .25s ease, opacity .2s ease';
    circulo.style.opacity = '0';
    circulo.style.transform = 'translate3d(0,-50px,0) scale(.7)';
    setTimeout(() => { circulo.style.transition = 'none'; }, 260);
  };

  document.addEventListener('touchstart', (e) => {
    puxando = false; candidato = false; distancia = 0;
    if (recarregando || e.touches.length !== 1) return;
    const alvo = e.target as Element;
    if (alvo.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [data-sem-puxar], [aria-roledescription="sortable"], [aria-roledescription="draggable"]')) return;
    if (!rolagemNoTopo(alvo)) return;
    candidato = true;
    inicioY = e.touches[0].clientY;
    inicioX = e.touches[0].clientX;
  }, { passive: true });

  // Não-passivo: durante o puxão segura o "elástico" do iPhone (senão a página balança junto e fica travado).
  document.addEventListener('touchmove', (e) => {
    if (!candidato) return;
    const dy = e.touches[0].clientY - inicioY;
    const dx = Math.abs(e.touches[0].clientX - inicioX);
    if (!puxando) {
      if (dy < 10) { if (dy < -4 || dx > 10) candidato = false; return; }
      if (dx > dy) { candidato = false; return; } // movimento de lado (trocar foto, arrastar card)
      puxando = true;
    }
    if (e.cancelable) e.preventDefault();
    // Resistência: puxa fácil no começo e vai ficando mais "pesado"
    distancia = Math.max(0, MAXIMO_PX * (1 - Math.exp(-dy / 170)));
    agendar();
  }, { passive: false });

  const soltar = () => {
    if (!puxando) { candidato = false; return; }
    if (quadro) { cancelAnimationFrame(quadro); quadro = 0; }
    if (distancia >= LIMITE_PX) {
      recarregando = true;
      circulo.style.transition = 'transform .2s ease';
      circulo.style.transform = `translate3d(0,${REPOUSO_PX - 38}px,0) scale(1)`;
      icone.animate?.([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 700, iterations: Infinity });
      setTimeout(() => window.location.reload(), 350);
    } else {
      voltar();
    }
    puxando = false; candidato = false; distancia = 0;
  };
  document.addEventListener('touchend', soltar, { passive: true });
  document.addEventListener('touchcancel', soltar, { passive: true });
}
