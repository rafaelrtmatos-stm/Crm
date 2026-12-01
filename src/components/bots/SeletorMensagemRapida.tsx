import React, { useEffect, useState } from 'react';
import { Zap, AlertTriangle } from 'lucide-react';
import { cn } from '../SharedUI';
import { inputCls, labelCls } from '../robozinho/ui';
import { carregarMensagensRapidas, QuickReply } from '../../lib/quickRepliesStorage';

// Escolher uma Mensagem rápida (Integrações → Mensagens rápidas). O bot usa o texto e a imagem dela na
// hora de enviar — o arquivo não é copiado, e se a mensagem rápida mudar, o bot já manda a nova.
export const SeletorMensagemRapida = ({ valor, onChange }: { valor?: { id: string; titulo?: string } | null; onChange: (v: { id: string; titulo: string } | null) => void }) => {
  const [lista, setLista] = useState<QuickReply[] | null>(null);
  useEffect(() => { carregarMensagensRapidas().then(setLista).catch(() => setLista([])); }, []);
  const atual = valor ? lista?.find(q => q.id === valor.id) : null;
  return (
    <div className="p-2.5 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-2">
      <label className={cn(labelCls, 'flex items-center gap-1.5')}><Zap size={12} className="text-amber-300" /> Mensagem rápida</label>
      <select value={valor?.id || ''} onChange={e => { const q = lista?.find(x => x.id === e.target.value); onChange(q ? { id: q.id, titulo: q.title } : null); }}
        className={cn(inputCls, 'bg-slate-900')}>
        <option value="">— Não usar (escrever abaixo) —</option>
        {(lista || []).map(q => <option key={q.id} value={q.id}>{q.title}{q.shortcut ? ` (${q.shortcut})` : ''}{q.imageUrl ? ' 🖼' : ''}</option>)}
      </select>
      {valor && !lista && <p className="text-[11px] text-white/40">Carregando...</p>}
      {valor && lista && !atual && <p className="text-[11px] text-amber-300 flex items-center gap-1"><AlertTriangle size={12} /> Essa mensagem rápida foi apagada. Escolha outra.</p>}
      {atual && (
        <div className="rounded-lg overflow-hidden border border-white/10 bg-slate-950">
          {atual.imageUrl && <img src={atual.imageUrl} alt="" className="w-full max-h-48 object-cover" />}
          <p className="px-2.5 py-2 text-xs text-white/80 whitespace-pre-wrap">{atual.text}</p>
        </div>
      )}
    </div>
  );
};

