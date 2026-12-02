// CAMPO DE DIGITAR COM A IA ATENDENDO — quando o Agente de IA está no comando da conversa, o campo
// fica travado (borda colorida + "A IA está atendendo…" + selo "Agente de IA"). Para responder, o
// atendente toca em PARAR (■): a conversa volta para o modo Sugestões e o campo libera.
//
// "Atendendo" = mesma regra do servidor (api/_lib/agente.js, responderComoAgente):
//   modo da conversa = Agente de IA (ou, sem modo escolhido, o padrão com a resposta automática ligada)
//   e sem pausa de "atendente respondeu há pouco" (ultimoHumanoEm + pausaAposAtendenteHoras).
// Atualiza sozinho pelo tempo real do estado da conversa (robozinho_knowledge tipo agente_estado).
import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, Loader2 } from 'lucide-react';
import { supabase } from '../../supabase';
import { carregarAgente, salvarModoConversa, telefoneChave, type AgenteConfig } from '../../lib/robozinhoAgente';
import { normalizarTelefoneBR } from '../../lib/phone';
import { showAlert } from '../../lib/notify';

const chaveDoEstado = (phone: string) => { const d = telefoneChave(phone); return d.length >= 10 && d.length <= 13 ? normalizarTelefoneBR(d) : d; };

function calcular(campos: any, agente: AgenteConfig | null): boolean {
  if (!agente) return false;
  const ra = agente.respostaAutomatica;
  const modo = campos?.modo;
  const escolhido = modo === 'agente';
  const peloPadrao = !modo && ra.ativa && ra.modoPadrao === 'agente';
  if (!escolhido && !peloPadrao) return false;
  const humano = campos?.ultimoHumanoEm ? new Date(campos.ultimoHumanoEm).getTime() : 0;
  if (humano && Date.now() - humano < (Number(ra.pausaAposAtendenteHoras) || 0) * 3600000) return false;
  return true;
}

export function useIaAtendendo(phone?: string | null) {
  const [atendendo, setAtendendo] = useState(false);
  const [ultimaIaEm, setUltimaIaEm] = useState<string | null>(null);
  const agenteRef = useRef<AgenteConfig | null>(null);
  const camposRef = useRef<any>(null);

  useEffect(() => {
    setAtendendo(false);
    setUltimaIaEm(null);
    camposRef.current = null;
    if (!phone) return;
    const chave = chaveDoEstado(phone);
    if (!chave) return;
    let vivo = true;
    const aplicar = (campos: any) => {
      camposRef.current = campos;
      if (!vivo) return;
      setAtendendo(calcular(campos, agenteRef.current));
      setUltimaIaEm(campos?.ultimaRespostaIaEm || null);
    };
    (async () => {
      try {
        const [agente, { data }] = await Promise.all([
          carregarAgente(),
          supabase.from('robozinho_knowledge').select('campos').eq('company_id', 'rafa-arts').eq('tipo', 'agente_estado').eq('titulo', chave)
            .order('updated_at', { ascending: false }).limit(1),
        ]);
        agenteRef.current = agente;
        aplicar(data?.[0]?.campos || null);
      } catch (err) {
        console.warn('[ia-atendendo] não foi possível ler o estado da conversa:', err);
      }
    })();
    const canal = supabase.channel(`ia-atendendo-${chave}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'robozinho_knowledge', filter: `titulo=eq.${chave}` }, (payload: any) => {
        const linha = payload?.new;
        if (!linha || linha.tipo !== 'agente_estado') return;
        aplicar(linha.campos || null);
      })
      .subscribe();
    // A pausa "atendente respondeu há pouco" vence sozinha: reavalia a cada minuto.
    const timer = setInterval(() => { if (vivo) setAtendendo(calcular(camposRef.current, agenteRef.current)); }, 60 * 1000);
    return () => { vivo = false; clearInterval(timer); supabase.removeChannel(canal); };
  }, [phone]);

  return { atendendo, ultimaIaEm };
}

/** O campo travado (no lugar do campo de digitar). */
export const CampoIaAtendendo = ({ phone, aguardandoIa }: { phone: string; aguardandoIa?: boolean }) => {
  const [parando, setParando] = useState(false);
  const parar = async () => {
    if (parando) return;
    setParando(true);
    try {
      await salvarModoConversa(phone, 'sugestoes');
    } catch {
      showAlert('Não foi possível parar a IA agora. Tente de novo.');
      setParando(false);
    }
  };
  return (
    <div className="relative rounded-[22px] p-[1.5px] bg-gradient-to-r from-emerald-400 via-lime-300 to-emerald-400">
      <div className="rounded-[21px] bg-[#161616] px-4 pt-3.5 pb-3">
        <p className="text-[15px] text-white/40 mb-3.5 flex items-center gap-2">
          {aguardandoIa && <span className="inline-flex gap-0.5"><span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-bounce" /><span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-bounce [animation-delay:120ms]" /><span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-bounce [animation-delay:240ms]" /></span>}
          {aguardandoIa ? 'A IA está respondendo…' : 'A IA está atendendo esta conversa…'}
        </p>
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-[13px] font-semibold text-white/70">
            <Sparkles size={14} className="text-emerald-300" /> Agente de IA
          </span>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-white/40 hidden sm:inline">Parar para responder</span>
            <button
              type="button"
              onClick={parar}
              aria-label="Parar a IA e responder"
              title="Parar a IA e responder você mesmo"
              className="w-11 h-11 rounded-full bg-white hover:bg-white/90 active:scale-95 transition-all flex items-center justify-center shrink-0"
            >
              {parando ? <Loader2 size={18} className="animate-spin text-slate-900" /> : <span className="w-3.5 h-3.5 rounded-[3px] bg-slate-950 block" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
