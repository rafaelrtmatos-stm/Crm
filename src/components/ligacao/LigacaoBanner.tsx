// Cartão "está ligando" no canto superior esquerdo do sistema (abaixo do topo), em qualquer tela.
// Aparece quando chega uma ligação no WhatsApp (api/_lib/ligacao.js) e some quando ela acaba
// (mostra "Ligação perdida/atendida/recusada" por alguns segundos). O atendimento é no celular.
import React, { useEffect, useState } from 'react';
import { Phone, PhoneMissed, PhoneOff, PhoneIncoming, Video, MessageCircle, X } from 'lucide-react';
import { cn } from '../SharedUI';

export type LigacaoAtiva = {
  id: string;            // id da mensagem em crm_messages
  phone: string;
  nome: string;
  foto?: string | null;
  video?: boolean;
  inicio: number;        // ms
  estado: 'tocando' | 'atendida' | 'recusada' | 'perdida';
};

const fmtTel = (p: string) => {
  const d = p.replace(/\D/g, '').replace(/^55/, '');
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : p;
};

export const LigacaoBanner = ({ ligacao, onAbrir, onFechar }: { ligacao: LigacaoAtiva | null; onAbrir: (l: LigacaoAtiva) => void; onFechar: () => void }) => {
  const [agora, setAgora] = useState(Date.now());
  useEffect(() => {
    if (!ligacao || ligacao.estado !== 'tocando') return;
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ligacao?.id, ligacao?.estado]);
  if (!ligacao) return null;

  const tocando = ligacao.estado === 'tocando';
  const seg = Math.max(0, Math.floor((agora - ligacao.inicio) / 1000));
  const tempo = `${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, '0')}`;
  const cor = tocando ? 'emerald' : ligacao.estado === 'atendida' ? 'sky' : 'rose';
  const Icone = tocando ? (ligacao.video ? Video : PhoneIncoming) : ligacao.estado === 'atendida' ? Phone : ligacao.estado === 'recusada' ? PhoneOff : PhoneMissed;
  const titulo = tocando ? `Ligando no WhatsApp${ligacao.video ? ' · vídeo' : ''}` : ligacao.estado === 'atendida' ? 'Ligação atendida' : ligacao.estado === 'recusada' ? 'Ligação recusada' : 'Ligação perdida';

  return (
    <div className="fixed left-3 top-[68px] z-[300] animate-in fade-in slide-in-from-top-3 duration-300" style={{ width: 340, maxWidth: 'calc(100vw - 24px)' }} role="alert" aria-live="assertive">
      <div className={cn('rounded-2xl border shadow-2xl backdrop-blur-xl overflow-hidden',
        cor === 'emerald' ? 'bg-[#0d1f1a]/95 border-emerald-400/40' : cor === 'sky' ? 'bg-[#0d1a24]/95 border-sky-400/40' : 'bg-[#241014]/95 border-rose-400/40')}>
        <div className="flex items-center gap-3 p-3">
          {/* foto com anéis pulsando enquanto toca */}
          <div className="relative shrink-0">
            {tocando && <span className="absolute inset-0 rounded-full bg-emerald-400/40 animate-ping" />}
            <div className={cn('relative w-12 h-12 rounded-full overflow-hidden border-2 flex items-center justify-center text-white font-black text-lg',
              cor === 'emerald' ? 'border-emerald-400 bg-emerald-700/50' : cor === 'sky' ? 'border-sky-400 bg-sky-700/50' : 'border-rose-400 bg-rose-700/50')}>
              {ligacao.foto ? <img src={ligacao.foto} alt="" className="w-full h-full object-cover" /> : (ligacao.nome || '?').trim().charAt(0).toUpperCase()}
            </div>
            <span className={cn('absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full flex items-center justify-center border-2 border-[#0d1f1a]',
              cor === 'emerald' ? 'bg-emerald-500' : cor === 'sky' ? 'bg-sky-500' : 'bg-rose-500')}>
              <Icone size={11} className={cn('text-white', tocando && 'animate-pulse')} />
            </span>
          </div>
          <div className="flex-1 min-w-0">
            <p className={cn('text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5',
              cor === 'emerald' ? 'text-emerald-300' : cor === 'sky' ? 'text-sky-300' : 'text-rose-300')}>
              {titulo}{tocando && <span className="text-white/50 font-bold normal-case tracking-normal">· {tempo}</span>}
            </p>
            <p className="text-sm font-bold text-white truncate">{ligacao.nome || fmtTel(ligacao.phone)}</p>
            <p className="text-[11px] text-white/50 truncate">{ligacao.nome ? fmtTel(ligacao.phone) : ''}{tocando ? `${ligacao.nome ? ' · ' : ''}atenda pelo celular` : ''}</p>
          </div>
          <button type="button" onClick={onFechar} className="self-start text-white/40 hover:text-white p-0.5" aria-label="Fechar aviso"><X size={15} /></button>
        </div>
        <div className="flex gap-2 px-3 pb-3">
          <button type="button" onClick={() => onAbrir(ligacao)}
            className={cn('flex-1 h-9 rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 active:scale-95',
              cor === 'emerald' ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950' : 'bg-white/10 hover:bg-white/15 text-white border border-white/15')}>
            <MessageCircle size={14} /> {tocando ? 'Abrir conversa' : 'Responder'}
          </button>
          {tocando && (
            <button type="button" onClick={onFechar} className="h-9 px-3 rounded-xl text-[11px] font-bold text-white/70 bg-white/5 border border-white/10 hover:bg-white/10">Silenciar</button>
          )}
        </div>
        {tocando && <div className="h-1 bg-emerald-400/20 overflow-hidden"><div className="h-full w-1/3 bg-emerald-400 animate-[progress_1.6s_ease-in-out_infinite]" style={{ animation: 'ligacaoBarra 1.6s ease-in-out infinite' }} /></div>}
      </div>
      <style>{`@keyframes ligacaoBarra { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }`}</style>
    </div>
  );
};
