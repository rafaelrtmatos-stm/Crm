// Cartão "Ligação recebida" no canto superior esquerdo do sistema (abaixo do topo), em qualquer tela.
// Só AVISA (o atendimento é no celular): "Abrir conversa" ou "Dispensar". Some quando para de tocar;
// depois fica a notificação no sino (com "Marcar como resolvido") e o histórico (HistoricoLigacoes).
import React from 'react';
import { PhoneIncoming, Video, MessageCircle } from 'lucide-react';

export type LigacaoAtiva = {
  id: string;            // id da mensagem em crm_messages
  phone: string;
  nome: string;
  foto?: string | null;
  video?: boolean;
  inicio: number;        // ms
  vezesHoje?: number;    // quantas ligações desse contato hoje (contando esta)
};

export const fmtTel = (p: string) => {
  const d = String(p || '').replace(/\D/g, '').replace(/^55/, '');
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : p;
};
export const fmtHora = (ms: number) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export const LigacaoBanner = ({ ligacao, onAbrir, onFechar }: { ligacao: LigacaoAtiva | null; onAbrir: (l: LigacaoAtiva) => void; onFechar: () => void }) => {
  if (!ligacao) return null;
  const Icone = ligacao.video ? Video : PhoneIncoming;
  return (
    <div className="fixed left-3 top-[68px] z-[300] animate-in fade-in slide-in-from-top-3 duration-300" style={{ width: 340, maxWidth: 'calc(100vw - 24px)' }} role="alert" aria-live="assertive">
      <div className="rounded-2xl border shadow-2xl backdrop-blur-xl overflow-hidden bg-[#0d1f1a]/95 border-emerald-400/40">
        <div className="flex items-center gap-3 p-3">
          <div className="relative shrink-0">
            <span className="absolute inset-0 rounded-full bg-emerald-400/40 animate-ping" />
            <div className="relative w-12 h-12 rounded-full overflow-hidden border-2 border-emerald-400 bg-emerald-700/50 flex items-center justify-center text-white font-black text-lg">
              {ligacao.foto ? <img src={ligacao.foto} alt="" className="w-full h-full object-cover" /> : (ligacao.nome || '?').trim().charAt(0).toUpperCase()}
            </div>
            <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full flex items-center justify-center border-2 border-[#0d1f1a] bg-emerald-500">
              <Icone size={11} className="text-white animate-pulse" />
            </span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-300 flex items-center gap-1.5">
              Ligação {ligacao.video ? 'de vídeo ' : ''}recebida <span className="text-white/60 font-bold">· {fmtHora(ligacao.inicio)}</span>
            </p>
            <p className="text-sm font-bold text-white truncate">{ligacao.nome || (ligacao.phone ? fmtTel(ligacao.phone) : 'Número não identificado')}</p>
            <p className="text-[11px] text-white/50 truncate">
              {ligacao.nome ? fmtTel(ligacao.phone) : !ligacao.phone ? 'O WhatsApp escondeu o número' : ''}
              {(ligacao.vezesHoje || 0) > 1 ? `${ligacao.nome ? ' · ' : ''}${ligacao.vezesHoje}ª ligação hoje` : ''}
            </p>
          </div>
        </div>
        <div className="flex gap-2 px-3 pb-3">
          {ligacao.phone && <button type="button" onClick={() => onAbrir(ligacao)}
            className="flex-1 h-9 rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 active:scale-95 bg-emerald-500 hover:bg-emerald-400 text-slate-950">
            <MessageCircle size={14} /> Abrir conversa
          </button>}
          <button type="button" onClick={onFechar} className={`h-9 px-3 ${ligacao.phone ? '' : 'flex-1 '}rounded-xl text-[11px] font-bold text-white/70 bg-white/5 border border-white/10 hover:bg-white/10`}>Dispensar</button>
        </div>
      </div>
    </div>
  );
};
