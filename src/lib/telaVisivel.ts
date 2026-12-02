// TECLADO DO CELULAR SEM EMPURRAR A TELA PARA CIMA.
//
// No iPhone, quando o teclado abre, o Safari não diminui a tela: ele "rola" a parte visível para cima
// para mostrar o campo de digitar. O que é position:fixed (o painel da conversa) fica para trás, e o topo
// (voltar, foto e nome do cliente) some. Aqui acompanhamos a parte REALMENTE visível (visualViewport) e
// publicamos em variáveis CSS:
//   --vvh    = altura visível (sem o teclado)
//   --vv-top = quanto a parte visível desceu
// A classe utilitária `tela-visivel` (src/index.css) usa isso para o painel ocupar exatamente o que se vê:
// topo sempre aparecendo e o campo de digitar logo acima do teclado. Sem visualViewport (navegador antigo),
// nada muda (cai em 100dvh).
export function acompanharTelaVisivel() {
  if (typeof window === 'undefined' || !window.visualViewport) return;
  const vv = window.visualViewport;
  const raiz = document.documentElement.style;
  let quadro = 0;
  const aplicar = () => {
    quadro = 0;
    raiz.setProperty('--vvh', `${Math.round(vv.height)}px`);
    raiz.setProperty('--vv-top', `${Math.max(0, Math.round(vv.offsetTop))}px`);
  };
  const agendar = () => { if (!quadro) quadro = requestAnimationFrame(aplicar); };
  aplicar();
  vv.addEventListener('resize', agendar);
  vv.addEventListener('scroll', agendar);
}
