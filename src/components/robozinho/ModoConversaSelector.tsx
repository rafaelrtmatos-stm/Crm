// Menu da conversa no chat (igual ao do WhatsApp Business) + bots:
//   * Modo: Minha resposta · Sugestões · Agente de IA (o botão "Sugerir resposta" continua sempre visível).
//   * Bot: iniciar um bot ativo nesta conversa, ou pausar o bot que está rodando nela.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, PenLine, Wand2, Sparkles, ChevronDown, Workflow, Pause, Play, Loader2 } from 'lucide-react';
import { supabase } from '../../supabase';
import { variantesTelefoneBR } from '../../lib/phone';
import { Bot, listarBots } from '../../lib/bots';
import { showConfirm } from '../../lib/notify';
import { cn } from '../SharedUI';
import { showAlert } from '../../lib/notify';
import { ModoConversa, MODOS_CONVERSA, lerModoConversa, salvarModoConversa, carregarAgente } from '../../lib/robozinhoAgente';

const ICONE: Record<ModoConversa, any> = { manual: PenLine, sugestoes: Wand2, agente: Sparkles };

export const ModoConversaSelector = ({ phone, nome, userId, iaAtiva = true, onModoChange, onSugestoes, pensando }: { phone?: string; nome?: string; userId?: string; iaAtiva?: boolean; onModoChange?: (m: ModoConversa) => void; onSugestoes?: () => void; pensando?: boolean }) => {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [botRodando, setBotRodando] = useState<{ sessaoIds: string[]; nome: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const digitos = (phone || '').replace(/\D/g, '');

  const lerBotRodando = async (lista?: Bot[]) => {
    if (!digitos) { setBotRodando(null); return; }
    // O número pode estar gravado com ou sem 55/9: procura em todas as variantes.
    const variantes = [...new Set([digitos, ...variantesTelefoneBR(phone || '')].map(v => String(v).replace(/\D/g, '')).filter(Boolean))];
    const { data } = await supabase.from('robozinho_knowledge').select('id,campos').eq('company_id', 'rafa-arts')
      .eq('tipo', 'bot_sessao').in('titulo', variantes).order('updated_at', { ascending: false });
    const s: any = data?.[0];
    if (!s) { setBotRodando(null); return; }
    let nomeBot = (lista || bots || []).find(x => x.id === s.campos?.botId)?.nome;
    if (!nomeBot && s.campos?.botId) {
      const { data: b } = await supabase.from('robozinho_knowledge').select('titulo').eq('id', s.campos.botId).maybeSingle();
      nomeBot = b?.titulo;
    }
    setBotRodando({ sessaoIds: (data || []).map((x: any) => x.id), nome: nomeBot || 'Bot' });
  };

  useEffect(() => { lerBotRodando(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [digitos]);
  const [modo, setModo] = useState<ModoConversa>('sugestoes');
  const [respostaAutoLigada, setRespostaAutoLigada] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [listaBots, setListaBots] = useState(false);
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
    // "Sugestões" = o antigo botão "Sugerir resposta": abre as categorias (Follow-up, Orçamento...).
    if (novo === 'sugestoes' && onSugestoes) setTimeout(onSugestoes, 0);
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

  const abrir = async () => {
    const r = botao.current?.getBoundingClientRect();
    if (r) setPos({ bottom: window.innerHeight - r.top + 8, left: Math.max(12, Math.min(r.left, window.innerWidth - 280 - 12)) });
    const vaiAbrir = !aberto;
    setAberto(vaiAbrir);
    setListaBots(false);
    if (vaiAbrir) {
      try { const lista = (await listarBots()).filter(b => b.ativo); setBots(lista); await lerBotRodando(lista); } catch { setBots([]); }
    }
  };

  const iniciarBot = async (b: Bot) => {
    setAberto(false);
    if (!phone || !(await showConfirm(`Iniciar o bot "${b.nome}" nesta conversa? Ele começa a enviar mensagens agora.`))) return;
    setOcupado(true);
    try {
      const resp = await fetch('/api/ai?rota=bot-iniciar', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({ phone, botId: b.id, nome }),
      });
      const dados = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(dados?.error || 'Não foi possível iniciar o bot.');
      setTimeout(() => lerBotRodando(), 1500);
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível iniciar o bot.');
    } finally { setOcupado(false); }
  };

  const pausarBot = async () => {
    setAberto(false);
    if (!botRodando || !(await showConfirm(`Parar o bot "${botRodando.nome}" nesta conversa? Ele para de enviar e de esperar respostas.`))) return;
    setOcupado(true);
    const { error } = await supabase.from('robozinho_knowledge').delete().in('id', botRodando.sessaoIds);
    setOcupado(false);
    if (error) { showAlert('Não foi possível parar o bot.'); return; }
    setBotRodando(null);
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
        {ocupado || pensando ? <Loader2 size={11} className="animate-spin" /> : botRodando ? <Workflow size={11} className="text-sky-300" /> : <Icone size={11} />}
        <span>{pensando ? 'Pensando...' : botRodando ? 'Bot' : `${MODOS_CONVERSA.find(m => m.id === modo)?.titulo}${pausado ? ' (pausado)' : ''}`}</span>
        <ChevronDown size={10} />
      </button>
      {aberto && pos && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={() => setAberto(false)} />
          <div className="fixed z-[9999] w-[280px] bg-slate-900 border border-white/10 rounded-2xl shadow-2xl p-1.5" style={{ bottom: pos.bottom, left: pos.left }}>
            {MODOS_CONVERSA.filter(m => iaAtiva || m.id === 'manual').map(m => {
              const I = ICONE[m.id];
              return (
                <button key={m.id} type="button" onClick={() => escolher(m.id)}
                  className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-xl hover:bg-white/5 text-left">
                  <span className="w-4 pt-0.5 shrink-0 text-white">{modo === m.id && !botRodando && <Check size={14} />}</span>
                  <I size={16} className="text-white/80 mt-0.5 shrink-0" />
                  <span>
                    <span className="block text-sm text-white">{m.titulo}</span>
                    <span className="block text-[11px] text-white/50">{m.descricao}{m.id === 'agente' && !respostaAutoLigada ? ' (resposta automática desligada)' : ''}</span>
                  </span>
                </button>
              );
            })}
            {/* 4ª opção: Bot — abre a lista para iniciar um bot, ou pausar o que está rodando */}
            <button type="button" onClick={() => setListaBots(v => !v)}
              className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-xl hover:bg-white/5 text-left">
              <span className="w-4 pt-0.5 shrink-0 text-white">{botRodando && <Check size={14} />}</span>
              <Workflow size={16} className="text-white/80 mt-0.5 shrink-0" />
              <span className="flex-1">
                <span className="block text-sm text-white">Bot</span>
                <span className="block text-[11px] text-white/50">{botRodando ? `"${botRodando.nome}" está conduzindo a conversa` : 'Um bot conduz a conversa por você'}</span>
              </span>
              <ChevronDown size={14} className={cn('text-white/40 mt-1 transition-transform', listaBots && 'rotate-180')} />
            </button>
            {listaBots && (
              <div className="ml-6 pl-2 border-l border-white/10 space-y-0.5">
                {botRodando && (
                  <button type="button" onClick={pausarBot} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left text-sm text-white">
                    <Pause size={14} className="text-amber-300 shrink-0" /> Parar bot "{botRodando.nome}"
                  </button>
                )}
                {bots === null ? <p className="text-xs text-white/40 px-2 py-1.5">Carregando bots...</p>
                  : bots.length === 0 ? <p className="text-xs text-white/40 px-2 py-1.5">Nenhum bot ativo. Crie em Integrações → Bots.</p>
                  : bots.map(b => (
                    <button key={b.id} type="button" onClick={() => iniciarBot(b)} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left text-sm text-white">
                      <Play size={14} className="text-sky-300 shrink-0" /> Iniciar "{b.nome}"
                    </button>
                  ))}
              </div>
            )}
          </div>
        </>,
        document.body
      )}
    </>
  );
};
