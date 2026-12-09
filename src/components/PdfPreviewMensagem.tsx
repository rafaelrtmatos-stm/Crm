// Prévia de PDF dentro da conversa (primeira página), igual a foto enviada pelo cliente.
// Clicar abre o PDF inteiro no visualizador do app. Renderiza só quando a mensagem aparece na tela
// e guarda a imagem em cache, pra não refazer ao rolar a lista.
import React, { useEffect, useRef, useState } from 'react';
import { FileText, Eye, Loader2 } from 'lucide-react';

type Props = { url: string; nome?: string; onAbrir: () => void };
type Previa = { img: string; paginas: number };

const cache = new Map<string, Previa>();
const emAndamento = new Map<string, Promise<Previa>>();

async function gerarPrevia(url: string): Promise<Previa> {
  const pronta = cache.get(url);
  if (pronta) return pronta;
  const rodando = emAndamento.get(url);
  if (rodando) return rodando;
  const tarefa = (async () => {
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
    // Para a prévia da 1a página basta baixar PEDAÇOS do PDF (requisições com Range), em vez do arquivo inteiro a cada
    // vez que a conversa abre (PDF de 20 MB x muitas mensagens = muito egress). Se o servidor não aceitar Range, ou der
    // erro, volta ao jeito antigo (baixa tudo).
    let doc: any;
    try {
      doc = await pdfjs.getDocument({ url, disableAutoFetch: true, disableStream: true, rangeChunkSize: 131072 }).promise;
    } catch {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const dados = new Uint8Array(await resp.arrayBuffer());
      doc = await pdfjs.getDocument({ data: dados }).promise;
    }
    const pagina = await doc.getPage(1);
    const base = pagina.getViewport({ scale: 1 });
    const escala = (320 / base.width) * Math.min(window.devicePixelRatio || 1, 2);
    const vp = pagina.getViewport({ scale: escala });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    await pagina.render({ canvasContext: canvas.getContext('2d')!, viewport: vp }).promise;
    const previa = { img: canvas.toDataURL('image/jpeg', 0.82), paginas: doc.numPages as number };
    try { doc.destroy(); } catch { /* */ }
    if (cache.size > 60) cache.delete(cache.keys().next().value as string);
    cache.set(url, previa);
    return previa;
  })();
  emAndamento.set(url, tarefa);
  try { return await tarefa; } finally { emAndamento.delete(url); }
}

export const PdfPreviewMensagem = ({ url, nome, onAbrir }: Props) => {
  const caixa = useRef<HTMLDivElement>(null);
  const [previa, setPrevia] = useState<Previa | null>(() => cache.get(url) || null);
  const [erro, setErro] = useState(false);

  useEffect(() => {
    if (previa || erro) return;
    const el = caixa.current;
    if (!el) return;
    let cancelado = false;
    const iniciar = () => gerarPrevia(url).then(p => { if (!cancelado) setPrevia(p); }).catch(() => { if (!cancelado) setErro(true); });
    if (typeof IntersectionObserver === 'undefined') { iniciar(); return () => { cancelado = true; }; }
    const obs = new IntersectionObserver(([e]) => { if (e.isIntersecting) { obs.disconnect(); iniciar(); } }, { rootMargin: '200px' });
    obs.observe(el);
    return () => { cancelado = true; obs.disconnect(); };
  }, [url, previa, erro]);

  return (
    <button type="button" onClick={onAbrir} className="block text-left w-[260px] max-w-full space-y-1.5 group/pdf cursor-pointer" title="Clique para ver o PDF">
      <div ref={caixa} className="relative overflow-hidden rounded-xl bg-slate-100 border border-slate-200 min-h-[120px] max-h-64 flex items-start justify-center">
        {previa ? (
          <img src={previa.img} alt={nome || 'PDF'} className="w-full h-auto object-top transition-transform duration-300 group-hover/pdf:scale-[1.02]" decoding="async" />
        ) : (
          <div className="h-[160px] w-full flex flex-col items-center justify-center gap-1.5 text-slate-400">
            {erro ? <FileText size={30} /> : <Loader2 size={22} className="animate-spin" />}
            <span className="text-[10px] font-bold">{erro ? 'Sem prévia' : 'Carregando prévia...'}</span>
          </div>
        )}
        <div className="absolute inset-0 bg-black/0 group-hover/pdf:bg-black/25 transition-colors flex items-center justify-center opacity-0 group-hover/pdf:opacity-100">
          <span className="bg-black/75 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg backdrop-blur-sm shadow-md flex items-center gap-1"><Eye size={12} /> Ver PDF</span>
        </div>
      </div>
      <div className="flex items-center gap-2 px-0.5">
        <FileText size={14} className="text-primary-600 shrink-0" />
        <p className="flex-1 min-w-0 font-bold text-slate-700 truncate">{nome || 'Documento.pdf'}</p>
        <span className="text-[9px] font-black uppercase tracking-widest text-primary-500 shrink-0">
          PDF{previa && previa.paginas > 1 ? ` · ${previa.paginas} pág.` : ''}
        </span>
      </div>
    </button>
  );
};
