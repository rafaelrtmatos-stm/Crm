// Seletor do modo da conversa no chat (igual ao do WhatsApp Business):
// Minha resposta · Sugestões · Agente de IA. Fica ao lado do botão "Sugerir resposta".
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, PenLine, Wand2, Sparkles, ChevronDown } from 'lucide-react';
import { cn } from '../SharedUI';
import { showAlert } from '../../lib/notify';
import { ModoConversa, MODOS_CONVERSA, lerModoConversa, salvarModoConversa, carregarAgente } from '../../lib/robozinhoAgente';

const ICONE: Record<ModoConversa, any> = { manual: PenLine, sugestoes: Wand2, agente: Sparkles };

export const ModoConversaSelector = ({ phone, onModoChange }: { phone?: string; onModoChange?: (m: ModoConversa) => void }) => {
  const [modo, setModo] = useState<ModoConversa>('sugestoes');
  const [respostaAutoLigada, setRespostaAutoLigada] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [pos, setPos] = useState<{ bottom: number; left: number } | null>(null);
  const botao = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const [salvo, agente] = await Promise.all([phone ? lerModoConversa(phone) : Promise.resolve(null), carregarAgente()]);
        if (!vivo) return;
        const efetivo = salvo || agente.respostaAutomatica.modoPadrao;
        setRespostaAutoLigada(agente.respostaAutomatica.ativa);
        setModo(efetivo);
        onModoChange?.(efetivo);
      } catch (err) {
        console.warn('[robozinho] não foi possível ler o modo da conversa:', err);
      }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  const escolher = async (novo: ModoConversa) => {
    setAberto(false);
    if (!phone || novo === modo) return;
    const anterior = modo;
    setModo(novo);
    onModoChange?.(novo);
    try {
      await salvarModoConversa(phone, novo);
      if (novo === 'agente' && !respostaAutoLigada) {
        showAlert('Modo Agente de IA salvo para esta conversa. Ele só começa a responder quando a Resposta automática for ligada em Integrações → Robozinho Rafa → Resposta automática.');
      }
    } catch (err) {
      console.error(err);
      setModo(anterior);
      onModoChange?.(anterior);
      showAlert('Não foi possível trocar o modo.');
    }
  };

  const abrir = () => {
    const r = botao.current?.getBoundingClientRect();
    if (r) setPos({ bottom: window.innerHeight - r.top + 8, left: Math.max(12, Math.min(r.left, window.innerWidth - 280 - 12)) });
    setAberto(v => !v);
  };

  const Icone = ICONE[modo];
  const pausado = modo === 'agente' && !respostaAutoLigada;

  return (
    <>
      <button
        ref={botao}
        type="button"
        onClick={abrir}
        title={MODOS_CONVERSA.find(m => m.id === modo)?.descricao}
        className={cn(
          'text-[9.5px] font-black uppercase tracking-wider px-2 py-1 rounded-lg border whitespace-nowrap flex items-center gap-1 shrink-0 transition-all',
          modo === 'agente' ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' : 'bg-white/5 border-white/10 text-white/60 hover:text-white'
        )}
      >
        <Icone size={11} />
        <span>{MODOS_CONVERSA.find(m => m.id === modo)?.titulo}{pausado ? ' (pausado)' : ''}</span>
        <ChevronDown size={10} />
      </button>
      {aberto && pos && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={() => setAberto(false)} />
          <div className="fixed z-[9999] w-[280px] bg-slate-900 border border-white/10 rounded-2xl shadow-2xl p-1.5" style={{ bottom: pos.bottom, left: pos.left }}>
            {MODOS_CONVERSA.map(m => {
              const I = ICONE[m.id];
              return (
                <button key={m.id} type="button" onClick={() => escolher(m.id)}
                  className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-xl hover:bg-white/5 text-left">
                  <span className="w-4 pt-0.5 shrink-0 text-white">{modo === m.id && <Check size={14} />}</span>
                  <I size={16} className="text-white/80 mt-0.5 shrink-0" />
                  <span>
                    <span className="block text-sm text-white">{m.titulo}</span>
                    <span className="block text-[11px] text-white/50">{m.descricao}{m.id === 'agente' && !respostaAutoLigada ? ' (resposta automática desligada)' : ''}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </>,
        document.body
      )}
    </>
  );
};
