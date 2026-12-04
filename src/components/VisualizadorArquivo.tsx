// Visualizador de arquivos (PDF e outros) dentro do app, com botão de FECHAR.
// No iPhone com o app instalado na tela inicial, abrir o PDF em "nova aba" abria uma tela sem
// nenhum botão de voltar (só o "salvar" do sistema) e o único jeito de sair era fechar o app.
// Aqui o PDF é desenhado página por página (pdf.js, carregado só quando abre) e o topo tem
// Fechar + Compartilhar/Salvar (folha do sistema, que volta pro app ao terminar).
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Share2, Download, FileText, Loader2, ZoomIn, ZoomOut } from 'lucide-react';

type Props = { url: string; nome?: string; onFechar: () => void };

const ehPdf = (url: string, nome?: string, tipo?: string) =>
  /pdf/i.test(tipo || '') || /\.pdf($|\?)/i.test(nome || '') || /\.pdf($|\?)/i.test(url);

export const VisualizadorArquivo = ({ url, nome, onFechar }: Props) => {
  const paginasRef = useRef<HTMLDivElement>(null);
  const [estado, setEstado] = useState<'carregando' | 'pdf' | 'sem-previa' | 'erro'>('carregando');
  const [blob, setBlob] = useState<Blob | null>(null);
  // O app trava o zoom de pinça, então o zoom é por botão (1x, 1.5x, 2x)
  const [zoom, setZoom] = useState(1);
  const nomeArquivo = nome || 'Documento';

  // Botão "voltar" do Android/gesto também fecha
  useEffect(() => {
    const aoTeclar = (e: KeyboardEvent) => { if (e.key === 'Escape') onFechar(); };
    window.addEventListener('keydown', aoTeclar);
    return () => window.removeEventListener('keydown', aoTeclar);
  }, [onFechar]);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const b = await resp.blob();
        if (cancelado) return;
        setBlob(b);
        if (!ehPdf(url, nome, b.type)) { setEstado('sem-previa'); return; }

        const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const workerUrl = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const doc = await pdfjs.getDocument({ data: new Uint8Array(await b.arrayBuffer()) }).promise;
        if (cancelado) return;
        setEstado('pdf');
        const caixa = paginasRef.current;
        if (!caixa) return;
        caixa.innerHTML = '';
        const largura = Math.min(window.innerWidth - 24, 900);
        const dpr = Math.min(window.devicePixelRatio || 1, 2) * 2; // resolução extra: continua nítido no zoom 2x
        for (let i = 1; i <= doc.numPages; i++) {
          if (cancelado) return;
          const pagina = await doc.getPage(i);
          const base = pagina.getViewport({ scale: 1 });
          const escala = largura / base.width;
          const vp = pagina.getViewport({ scale: escala * dpr });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          canvas.style.width = '100%';
          canvas.style.height = 'auto';
          canvas.className = 'block bg-white rounded shadow-lg mb-3';
          caixa.appendChild(canvas);
          await pagina.render({ canvasContext: canvas.getContext('2d')!, viewport: vp }).promise;
        }
      } catch (err) {
        console.warn('Visualizador de arquivo:', err);
        if (!cancelado) setEstado('erro');
      }
    })();
    return () => { cancelado = true; };
  }, [url, nome]);

  const compartilhar = async () => {
    try {
      const b = blob || await (await fetch(url)).blob();
      const arquivo = new File([b], nomeArquivo, { type: b.type || 'application/octet-stream' });
      if ((navigator as any).canShare?.({ files: [arquivo] })) {
        await navigator.share({ files: [arquivo], title: nomeArquivo });
        return;
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(b);
      link.download = nomeArquivo;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (err: any) {
      if (err?.name !== 'AbortError') console.warn('Compartilhar arquivo:', err);
    }
  };

  // Download direto do arquivo (sem folha de compartilhar)
  const baixar = async () => {
    try {
      const b = blob || await (await fetch(url)).blob();
      const nomeFinal = /\.[a-z0-9]{2,5}$/i.test(nomeArquivo) ? nomeArquivo : `${nomeArquivo}${ehPdf(url, nome, b.type) ? '.pdf' : ''}`;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(b);
      link.download = nomeFinal;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (err) {
      console.warn('Baixar arquivo:', err);
    }
  };

  return createPortal(
    <div className="tela-visivel z-[500] flex flex-col bg-slate-950/98" role="dialog" aria-label={nomeArquivo}>
      <div className="shrink-0 flex items-center gap-2 px-3 pt-[calc(env(safe-area-inset-top,0px)+0.5rem)] pb-2 border-b border-white/10 bg-slate-900">
        <button type="button" onClick={onFechar} className="h-10 px-3 shrink-0 rounded-xl bg-white/10 text-white text-sm font-bold flex items-center gap-1.5 active:scale-95">
          <X size={18} /> Fechar
        </button>
        <p className="flex-1 min-w-0 truncate text-sm font-bold text-white/80">{nomeArquivo}</p>
        {estado === 'pdf' && (
          <button type="button" onClick={() => setZoom(z => (z >= 2 ? 1 : z + 0.5))} className="h-10 w-10 shrink-0 rounded-xl bg-white/10 text-white flex items-center justify-center active:scale-95" title="Zoom">
            {zoom >= 2 ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
          </button>
        )}
        <button type="button" onClick={baixar} className="h-10 px-3 shrink-0 rounded-xl bg-primary-500 text-slate-950 text-sm font-black flex items-center gap-1.5 active:scale-95" title="Baixar arquivo">
          <Download size={16} /> Baixar
        </button>
        <button type="button" onClick={compartilhar} className="h-10 w-10 shrink-0 rounded-xl bg-white/10 text-white flex items-center justify-center active:scale-95" title="Compartilhar">
          <Share2 size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-auto overscroll-contain p-3 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)]">
        {estado === 'carregando' && (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-white/60 text-sm"><Loader2 className="animate-spin" size={28} /> Abrindo arquivo...</div>
        )}
        {(estado === 'sem-previa' || estado === 'erro') && (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-center text-white/70 text-sm px-6">
            <FileText size={44} className="text-white/40" />
            <p className="font-bold text-white">{nomeArquivo}</p>
            <p>{estado === 'erro' ? 'Não consegui mostrar esse arquivo aqui.' : 'Esse tipo de arquivo não tem prévia.'} Use o botão abaixo para salvar ou abrir em outro app.</p>
            <button type="button" onClick={compartilhar} className="h-11 px-5 rounded-xl bg-primary-500 text-slate-950 font-black flex items-center gap-2 active:scale-95"><Download size={16} /> Salvar / Abrir em outro app</button>
          </div>
        )}
        <div ref={paginasRef} className={estado === 'pdf' ? 'mx-auto' : 'hidden'} style={{ width: `${zoom * 100}%`, maxWidth: zoom === 1 ? 900 : 'none' }} />
      </div>
    </div>,
    document.body
  );
};
