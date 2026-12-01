// Canto inferior direito da conversa: quantos bots estão rodando nela, com "Parar" para cada um.
// Some sozinho quando nenhum bot está rodando (cada bot sai da lista ao chegar no fim).
import React, { useState } from 'react';
import { Workflow, Square, X, Loader2 } from 'lucide-react';
import { cn } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import { BotRodando } from '../../lib/botsRodando';

export const BotsRodandoChip = ({ lista, parar, className }: { lista: BotRodando[]; parar: (b: BotRodando | BotRodando[]) => Promise<void>; className?: string }) => {
  const [aberto, setAberto] = useState(false);
  const [parando, setParando] = useState<string | null>(null);
  if (!lista.length) return null;

  const pararUm = async (b: BotRodando | BotRodando[], rotulo: string) => {
    if (!(await showConfirm(`${rotulo}? Ele para de enviar e de esperar respostas nesta conversa.`))) return;
    setParando(Array.isArray(b) ? 'todos' : b.botId);
    try { await parar(b); } catch { showAlert('Não foi possível parar o bot.'); } finally { setParando(null); }
  };

  return (
    <div className={cn('z-30 flex flex-col items-end gap-1.5', className)}>
      {aberto && (
        <div className="w-64 rounded-2xl bg-slate-900/95 border border-white/15 shadow-2xl backdrop-blur-md p-1.5">
          <div className="flex items-center px-2 py-1">
            <span className="text-[9px] font-black uppercase tracking-widest text-white/50">Bots nesta conversa</span>
            <button type="button" onClick={() => setAberto(false)} className="ml-auto text-white/40 hover:text-white" aria-label="Fechar"><X size={13} /></button>
          </div>
          {lista.map(b => (
            <div key={b.botId} className="flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-white/5">
              <Workflow size={14} className="text-sky-300 shrink-0" />
              <span className="flex-1 min-w-0">
                <span className="block text-xs font-bold text-white truncate">{b.nome}</span>
                <span className="block text-[10px] text-white/40">{b.esperando || 'rodando'}</span>
              </span>
              <button type="button" onClick={() => pararUm(b, `Parar o bot "${b.nome}"`)} disabled={!!parando}
                className="h-7 px-2 rounded-lg text-[10px] font-bold text-amber-200 bg-amber-500/10 border border-amber-500/30 hover:bg-amber-500/20 flex items-center gap-1">
                {parando === b.botId ? <Loader2 size={11} className="animate-spin" /> : <Square size={10} />} Parar
              </button>
            </div>
          ))}
          {lista.length > 1 && (
            <button type="button" onClick={() => pararUm(lista, `Parar os ${lista.length} bots`)} disabled={!!parando}
              className="w-full mt-1 h-8 rounded-xl text-[11px] font-bold text-rose-200 bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20">
              {parando === 'todos' ? 'Parando...' : 'Parar todos'}
            </button>
          )}
        </div>
      )}
      <button type="button" onClick={() => setAberto(v => !v)} title="Bots rodando nesta conversa"
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-sky-500/15 hover:bg-sky-500/25 text-sky-100 border border-sky-400/40 shadow-xl backdrop-blur-md active:scale-95">
        <span className="relative flex w-2 h-2"><span className="absolute inline-flex w-full h-full rounded-full bg-sky-400 opacity-70 animate-ping" /><span className="relative inline-flex w-2 h-2 rounded-full bg-sky-400" /></span>
        <Workflow size={13} />
        <span className="text-[11px] font-bold">{lista.length === 1 ? `Bot: ${lista[0].nome}` : `${lista.length} bots ativos`}</span>
      </button>
    </div>
  );
};
