// Botões de uma tarefa com data: Concluir, Remarcar (escolher data/hora) e Adiar (+1h, +3h, amanhã
// no mesmo horário ou personalizado). Usado na aba Tarefas do chat e no painel do contato.
import React, { useState } from 'react';
import { Check, CalendarClock, Clock } from 'lucide-react';
import { cn } from './SharedUI';

const paraInputLocal = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const AcoesTarefa: React.FC<{
  dueAt: string;
  compacto?: boolean;
  onConcluir: () => void;
  onNovaData: (iso: string) => void;
}> = ({ dueAt, compacto, onConcluir, onNovaData }) => {
  const [menu, setMenu] = useState<null | 'adiar' | 'data'>(null);
  const [valor, setValor] = useState(() => paraInputLocal(new Date(Math.max(Date.now(), new Date(dueAt).getTime()) + 60 * 60000)));
  const base = () => Math.max(Date.now(), new Date(dueAt).getTime());
  const adiar = (ms: number) => { onNovaData(new Date(base() + ms).toISOString()); setMenu(null); };
  const amanha = () => { const d = new Date(dueAt); const n = new Date(); n.setDate(n.getDate() + 1); n.setHours(d.getHours(), d.getMinutes(), 0, 0); onNovaData(n.toISOString()); setMenu(null); };
  const bt = cn('rounded-lg font-bold flex items-center justify-center gap-1 cursor-pointer border', compacto ? 'h-7 px-2 text-[10px]' : 'h-8 px-2.5 text-[11px]');
  return (
    <div className="w-full mt-2 space-y-2">
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={onConcluir} className={cn(bt, 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25')}><Check size={12} /> Concluir</button>
        <button type="button" onClick={() => setMenu(menu === 'data' ? null : 'data')} className={cn(bt, 'bg-sky-500/15 border-sky-500/30 text-sky-300 hover:bg-sky-500/25')}><CalendarClock size={12} /> Remarcar</button>
        <button type="button" onClick={() => setMenu(menu === 'adiar' ? null : 'adiar')} className={cn(bt, 'bg-amber-500/15 border-amber-500/30 text-amber-300 hover:bg-amber-500/25')}><Clock size={12} /> Adiar</button>
      </div>
      {menu === 'adiar' && (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => adiar(60 * 60000)} className={cn(bt, 'bg-white/5 border-white/10 text-white/80 hover:bg-white/10')}>+1 hora</button>
          <button type="button" onClick={() => adiar(3 * 60 * 60000)} className={cn(bt, 'bg-white/5 border-white/10 text-white/80 hover:bg-white/10')}>+3 horas</button>
          <button type="button" onClick={amanha} className={cn(bt, 'bg-white/5 border-white/10 text-white/80 hover:bg-white/10')}>Amanhã</button>
          <button type="button" onClick={() => setMenu('data')} className={cn(bt, 'bg-white/5 border-white/10 text-white/80 hover:bg-white/10')}>Personalizado</button>
        </div>
      )}
      {menu === 'data' && (
        <div className="flex gap-1.5">
          <input type="datetime-local" value={valor} onChange={(e) => setValor(e.target.value)}
            className="flex-1 min-w-0 h-8 bg-white/5 border border-white/10 rounded-lg px-2 text-xs text-white focus:outline-none focus:border-sky-500" />
          <button type="button" disabled={!valor} onClick={() => { const d = new Date(valor); if (!Number.isNaN(d.getTime())) { onNovaData(d.toISOString()); setMenu(null); } }}
            className={cn(bt, 'bg-sky-500 border-sky-500 text-slate-950 disabled:opacity-50')}>Salvar</button>
        </div>
      )}
    </div>
  );
};
