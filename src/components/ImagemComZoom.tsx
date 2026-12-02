// Imagem com zoom para o visualizador de fotos da conversa.
// Celular: pinça com dois dedos, toque duplo (2,5x / volta), arrastar com um dedo quando ampliada.
// Computador: rodinha do mouse, clique duplo e arrastar. Botões − / + / 1:1 embaixo para os dois.
// Avisa o pai (onZoomChange) para ele não trocar de foto nem fechar enquanto a imagem está ampliada.
import React, { useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';

const MIN = 1;
const MAX = 5;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

type Props = { src: string; alt?: string; className?: string; onZoomChange?: (ampliada: boolean) => void };

export const ImagemComZoom: React.FC<Props> = ({ src, alt, className, onZoomChange }) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const [t, setT] = useState({ s: 1, x: 0, y: 0 });
  const tRef = useRef(t);
  tRef.current = t;
  const ponteiros = useRef(new Map<number, { x: number; y: number }>());
  const gesto = useRef<{ dist0: number; s0: number; x0: number; y0: number; px0: number; py0: number } | null>(null);
  const ultimoToque = useRef<{ t: number; x: number; y: number } | null>(null);
  const moveu = useRef(false);

  const ampliada = t.s > 1.01;
  useEffect(() => { onZoomChange?.(ampliada); }, [ampliada, onZoomChange]);
  useEffect(() => { setT({ s: 1, x: 0, y: 0 }); }, [src]);

  // Não deixa a imagem sair da tela ao arrastar.
  const limitar = (s: number, x: number, y: number) => {
    const el = imgRef.current;
    if (!el || s <= 1) return { s: Math.max(s, MIN), x: 0, y: 0 };
    const w = el.offsetWidth, h = el.offsetHeight;
    const mx = (w * (s - 1)) / 2, my = (h * (s - 1)) / 2;
    return { s, x: clamp(x, -mx, mx), y: clamp(y, -my, my) };
  };

  // Amplia mantendo o ponto (clientX/Y) parado embaixo do dedo/mouse.
  const zoomEm = (novoS: number, clientX?: number, clientY?: number) => {
    const el = imgRef.current;
    const atual = tRef.current;
    const s = clamp(novoS, MIN, MAX);
    if (!el || clientX == null || clientY == null) { setT(limitar(s, atual.x * (s / atual.s), atual.y * (s / atual.s))); return; }
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2; // centro já transformado
    const k = s / atual.s;
    const x = atual.x + (clientX - cx) * (1 - k);
    const y = atual.y + (clientY - cy) * (1 - k);
    setT(limitar(s, x, y));
  };

  const aoApertar = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    ponteiros.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moveu.current = false;
    const lista = [...ponteiros.current.values()];
    const atual = tRef.current;
    if (lista.length === 2) {
      const [a, b] = lista;
      gesto.current = { dist0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: atual.s, x0: atual.x, y0: atual.y, px0: (a.x + b.x) / 2, py0: (a.y + b.y) / 2 };
    } else if (lista.length === 1) {
      gesto.current = { dist0: 0, s0: atual.s, x0: atual.x, y0: atual.y, px0: e.clientX, py0: e.clientY };
    }
  };

  const aoMover = (e: React.PointerEvent) => {
    if (!ponteiros.current.has(e.pointerId)) return;
    ponteiros.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesto.current;
    if (!g) return;
    const lista = [...ponteiros.current.values()];
    if (lista.length >= 2) {
      const [a, b] = lista;
      const s = clamp(g.s0 * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist0), MIN, MAX);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      moveu.current = true;
      setT(limitar(s, g.x0 * (s / g.s0) + (mx - g.px0), g.y0 * (s / g.s0) + (my - g.py0)));
    } else if (lista.length === 1 && tRef.current.s > 1) {
      const dx = e.clientX - g.px0, dy = e.clientY - g.py0;
      if (Math.abs(dx) + Math.abs(dy) > 4) moveu.current = true;
      setT(limitar(tRef.current.s, g.x0 + dx, g.y0 + dy));
    }
  };

  const aoSoltar = (e: React.PointerEvent) => {
    const estavam = ponteiros.current.size;
    ponteiros.current.delete(e.pointerId);
    // Saiu de 2 dedos para 1: recomeça o arraste do ponto atual (sem pulo).
    const resto = [...ponteiros.current.values()];
    if (resto.length === 1) {
      const atual = tRef.current;
      gesto.current = { dist0: 0, s0: atual.s, x0: atual.x, y0: atual.y, px0: resto[0].x, py0: resto[0].y };
      return;
    }
    gesto.current = null;
    if (estavam !== 1 || moveu.current) return;
    // Toque duplo: 2,5x no ponto tocado; se já ampliada, volta ao normal.
    const agora = Date.now();
    const ult = ultimoToque.current;
    if (ult && agora - ult.t < 320 && Math.hypot(ult.x - e.clientX, ult.y - e.clientY) < 30) {
      ultimoToque.current = null;
      if (tRef.current.s > 1.01) setT({ s: 1, x: 0, y: 0 });
      else zoomEm(2.5, e.clientX, e.clientY);
    } else {
      ultimoToque.current = { t: agora, x: e.clientX, y: e.clientY };
    }
  };

  // Rodinha do mouse (precisa ser listener não-passivo para impedir a rolagem da página)
  useEffect(() => {
    const el = imgRef.current;
    if (!el) return;
    const roda = (ev: WheelEvent) => {
      ev.preventDefault();
      zoomEm(tRef.current.s * Math.exp(-ev.deltaY * 0.0015), ev.clientX, ev.clientY);
    };
    el.addEventListener('wheel', roda, { passive: false });
    return () => el.removeEventListener('wheel', roda);
  }, []);

  const botao = 'w-10 h-10 rounded-full bg-black/60 hover:bg-black/80 border border-white/15 text-white flex items-center justify-center active:scale-95 disabled:opacity-30 cursor-pointer';
  return (
    <>
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        draggable={false}
        onPointerDown={aoApertar}
        onPointerMove={aoMover}
        onPointerUp={aoSoltar}
        onPointerCancel={aoSoltar}
        className={className}
        style={{
          transform: `translate3d(${t.x}px, ${t.y}px, 0) scale(${t.s})`,
          transition: gesto.current ? 'none' : 'transform 0.15s ease-out',
          touchAction: 'none',
          cursor: ampliada ? 'grab' : 'zoom-in',
          position: 'relative',
          zIndex: ampliada ? 5 : undefined,
        }}
      />
      <div className="mt-3 flex items-center gap-2 relative z-10" onClick={(e) => e.stopPropagation()}>
        <button type="button" className={botao} onClick={() => zoomEm(tRef.current.s / 1.5)} disabled={!ampliada} title="Diminuir zoom" aria-label="Diminuir zoom"><ZoomOut size={18} /></button>
        <span className="min-w-[3.25rem] text-center text-xs font-bold text-white/70 tabular-nums">{Math.round(t.s * 100)}%</span>
        <button type="button" className={botao} onClick={() => zoomEm(tRef.current.s * 1.5)} disabled={t.s >= MAX} title="Aumentar zoom" aria-label="Aumentar zoom"><ZoomIn size={18} /></button>
        {ampliada && <button type="button" className={botao} onClick={() => setT({ s: 1, x: 0, y: 0 })} title="Tamanho normal" aria-label="Tamanho normal"><Maximize2 size={16} /></button>}
      </div>
    </>
  );
};
