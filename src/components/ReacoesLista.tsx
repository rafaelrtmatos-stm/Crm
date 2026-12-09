// Lista de quem reagiu a uma mensagem (igual ao WhatsApp Web): toca nas reações embaixo da mensagem e abre
// uma janelinha com abas "Todas N", "👍 2", "❤️ 1"... Cada linha: foto, nome e emoji. Tocar na pessoa abre a
// conversa com ela; na sua reação aparece "Toque para remover".
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './SharedUI';

export interface Reacao { emoji: string; sender?: string; fromMe?: boolean; phone?: string; jid?: string; at?: string }

const Foto: React.FC<{ phone?: string; rotulo: string; buscarFoto?: (phone: string) => Promise<string | null> }> = ({ phone, rotulo, buscarFoto }) => {
  const [foto, setFoto] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    if (phone && buscarFoto) buscarFoto(phone).then((u) => { if (vivo) setFoto(u); }).catch(() => {});
    return () => { vivo = false; };
  }, [phone, buscarFoto]);
  return (
    <div className="w-10 h-10 rounded-full overflow-hidden shrink-0 bg-slate-600 flex items-center justify-center">
      {foto
        ? <img src={foto} alt="" className="w-full h-full object-cover" onError={() => setFoto(null)} referrerPolicy="no-referrer" />
        : <span className="text-sm font-black text-white">{rotulo.replace(/^\+/, '').slice(0, 1).toUpperCase()}</span>}
    </div>
  );
};

export const ReacoesLista: React.FC<{
  reacoes: Reacao[];
  ancora: DOMRect;
  onFechar: () => void;
  onRemoverMinha?: () => void;
  onAbrirConversa?: (phone: string, nome: string) => void;
  nomeDoTelefone?: (phone: string) => string | null;
  buscarFoto?: (phone: string) => Promise<string | null>;
  /** Telefone de quem reagiu quando a reação não trouxe (antigas, ou só com o código @lid): procura no grupo. */
  telefoneDe?: (r: Reacao) => string | null;
}> = ({ reacoes, ancora, onFechar, onRemoverMinha, onAbrirConversa, nomeDoTelefone, buscarFoto, telefoneDe }) => {
  const [aba, setAba] = useState<string>('todas');
  const caixa = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });

  // Sua reação primeiro, depois as mais recentes.
  const ordenadas = useMemo(() => [...reacoes].sort((a, b) => (Number(!!b.fromMe) - Number(!!a.fromMe)) || String(b.at || '').localeCompare(String(a.at || ''))), [reacoes]);
  const contagem = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of reacoes) m.set(r.emoji, (m.get(r.emoji) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [reacoes]);
  const visiveis = aba === 'todas' ? ordenadas : ordenadas.filter((r) => r.emoji === aba);

  // Posição: embaixo das reações; se não couber, em cima. Sempre dentro da tela.
  useLayoutEffect(() => {
    const el = caixa.current; if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight, m = 8;
    const left = Math.min(Math.max(m, ancora.left + ancora.width / 2 - w / 2), window.innerWidth - w - m);
    const embaixo = ancora.bottom + 6;
    const top = embaixo + h <= window.innerHeight - m ? embaixo : Math.max(m, ancora.top - h - 6);
    setPos({ top, left });
  }, [ancora, aba, reacoes.length]);

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') onFechar(); };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [onFechar]);

  return createPortal(
    <div className="fixed inset-0 z-[500]" onClick={onFechar}>
      <div
        ref={caixa}
        role="dialog"
        aria-label="Reações"
        onClick={(e) => e.stopPropagation()}
        style={{ top: pos.top, left: pos.left }}
        className="tema-proprio fixed w-[300px] max-w-[calc(100vw-16px)] rounded-xl bg-[#233138] text-white shadow-2xl border border-white/10 overflow-hidden"
      >
        <div className="flex gap-1 px-2 pt-2 border-b border-white/10 overflow-x-auto no-scrollbar">
          {[['todas', reacoes.length] as [string, number], ...contagem].map(([chave, n]) => (
            <button
              key={chave}
              type="button"
              onClick={() => setAba(chave)}
              className={cn(
                'px-3 pb-2 pt-1 text-sm font-semibold whitespace-nowrap border-b-2 cursor-pointer',
                aba === chave ? 'border-emerald-400 text-emerald-300' : 'border-transparent text-white/70 hover:text-white',
              )}
            >
              {chave === 'todas' ? `Todas ${n}` : `${chave} ${n}`}
            </button>
          ))}
        </div>
        <div className="max-h-[300px] overflow-y-auto py-1">
          {visiveis.map((r0, k) => {
            const r = r0.fromMe || r0.phone ? r0 : { ...r0, phone: telefoneDe?.(r0) || undefined };
            const nome = r.fromMe ? 'Você' : ((r.phone && nomeDoTelefone?.(r.phone)) || r.sender || (r.phone ? `+${r.phone}` : 'Contato'));
            const podeAbrir = !r.fromMe && !!r.phone && !!onAbrirConversa;
            const podeRemover = !!r.fromMe && !!onRemoverMinha;
            const clicavel = podeAbrir || podeRemover;
            return (
              <button
                key={`${r.phone || r.sender || 'eu'}-${k}`}
                type="button"
                disabled={!clicavel}
                onClick={() => {
                  if (podeRemover) { onRemoverMinha!(); onFechar(); }
                  else if (podeAbrir) { onAbrirConversa!(r.phone!, nome.startsWith('+') ? '' : nome); onFechar(); }
                }}
                className={cn('w-full flex items-center gap-3 px-3 py-2 text-left', clicavel ? 'hover:bg-white/5 cursor-pointer' : 'cursor-default')}
                title={podeAbrir ? `Conversar com ${nome}` : undefined}
              >
                <Foto phone={r.fromMe ? undefined : r.phone} rotulo={nome} buscarFoto={buscarFoto} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[14px] truncate">{nome}</div>
                  {podeRemover && <div className="text-xs text-white/60">Toque para remover</div>}
                </div>
                <span className="text-xl leading-none shrink-0">{r.emoji}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
};
