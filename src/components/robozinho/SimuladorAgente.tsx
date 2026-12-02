// Simulador do Agente de IA: uma conversa de teste, igual ao WhatsApp, sem enviar nada a ninguém.
// Usa as MESMAS instruções, conhecimento e produtos do Agente de verdade (api/_lib/agente.js → simularAgente).
//
// Editar resposta: toque em "Editar" numa resposta da IA, corrija e salve. A correção:
//   1. troca a resposta na conversa de teste (o resto da conversa já segue com ela);
//   2. vira um EXEMPLO no Conhecimento ("Cliente: ... / Resposta ideal: ...") — a IA passa a usar na hora,
//      no teste e no WhatsApp. Editar de novo a mesma resposta atualiza o mesmo exemplo.
//
// Modo ENSINAR (seletor no campo de digitar): a mensagem é uma novidade para o Robozinho, não um cliente.
// O servidor (api/_lib/ensinar.js) atualiza o conhecimento por assunto e devolve o cartão "Atualizei"
// (Desfazer / Editar / Atualizar no PDV). Se a novidade for ambígua, o Robozinho pergunta antes de gravar.
// Mensagens de ensino NÃO entram na conversa que a IA vê no modo Perguntar.
import React, { useEffect, useRef, useState } from 'react';
import { Send, RotateCcw, Pencil, Check, X, Loader2, UserRound, Sparkles, Moon, RefreshCw, GraduationCap, Trash2, MessageCircleQuestion, Undo2, Store, Bot } from 'lucide-react';
import { GlassCard, cn } from '../SharedUI';
import { supabase } from '../../supabase';
import { showAlert, showConfirm } from '../../lib/notify';
import { salvarConhecimento, excluirConhecimento } from '../../lib/robozinhoAgente';

type Ensino = {
  acao: 'criar' | 'atualizar';
  id: string;
  titulo: string;
  conteudo: string;
  mudou: { antes: string; depois: string }[];
  manteve: string[];
  anterior: { titulo: string; conteudo: string } | null;
  campos: Record<string, any>;
  produto: { id: string; nome: string; precoAtual: number; precoNovo: number } | null;
  desfeito?: boolean;
  pdvAtualizado?: boolean;
};

type Msg = {
  id: string;
  // cliente/ia = conversa de teste (modo Perguntar) · dono/ensino/robo = modo Ensinar
  de: 'cliente' | 'ia' | 'dono' | 'ensino' | 'robo';
  ensino?: Ensino;
  texto: string;
  info?: { encaminharHumano?: boolean; dadosCliente?: Record<string, any>; agendamento?: any; linkPagamento?: boolean; modelo?: string | null; referencias?: { texto: string; data?: string }[]; ensinados?: string[] };
  exemploId?: string;   // exemplo salvo a partir desta resposta
  editada?: boolean;
};

const novoId = () => Math.random().toString(36).slice(2, 10);

export const SimuladorAgente = ({ userId, userName }: { userId?: string; userName?: string }) => {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [texto, setTexto] = useState('');
  const [nome, setNome] = useState('Cliente teste');
  const [fechado, setFechado] = useState(false);
  const [pensando, setPensando] = useState(false);
  const [editando, setEditando] = useState<string | null>(null);
  const [rascunho, setRascunho] = useState('');
  const [salvando, setSalvando] = useState(false);
  const fim = useRef<HTMLDivElement>(null);
  const [modo, setModo] = useState<'perguntar' | 'ensinar'>('perguntar');
  // Pergunta do Robozinho esperando resposta do dono (modo Ensinar).
  const [pendente, setPendente] = useState<{ novidade: string; pergunta: string } | null>(null);
  const [editandoEnsino, setEditandoEnsino] = useState<string | null>(null);
  const [rascunhoEnsino, setRascunhoEnsino] = useState('');

  useEffect(() => { fim.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [msgs.length, pensando]);

  // Pergunta à IA com a conversa até `ate` (exclusive) e a mensagem do cliente em `ate - 1`.
  const perguntar = async (lista: Msg[]) => {
    const ultima = lista[lista.length - 1];
    if (!ultima || ultima.de !== 'cliente') return;
    setPensando(true);
    try {
      const resp = await fetch('/api/ai?rota=agente-simular', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({
          conversa: lista.slice(0, -1).filter(m => m.de === 'cliente' || m.de === 'ia').map(m => ({ de: m.de === 'cliente' ? 'cliente' : 'atendente', texto: m.texto })),
          mensagem: ultima.texto, nome, fechado,
        }),
      });
      const d = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(d?.error || 'Não foi possível simular agora.');
      setMsgs([...lista, { id: novoId(), de: 'ia', texto: d.resposta || '(a IA não escreveu nada — só passaria para a equipe)', info: d }]);
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível simular agora.');
    } finally { setPensando(false); }
  };

  const ensinar = async (t: string, lista: Msg[]) => {
    setPensando(true);
    try {
      const resp = await fetch('/api/ai?rota=robozinho-ensinar', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({ texto: t, autor: userName || 'Dono', pendente }),
      });
      const d = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(d?.error || 'Não foi possível atualizar o conhecimento agora.');
      if (d.acao === 'perguntar') {
        setPendente(d.pendente || null);
        setMsgs([...lista, { id: novoId(), de: 'robo', texto: d.pergunta }]);
      } else {
        setPendente(null);
        setMsgs([...lista, { id: novoId(), de: 'ensino', texto: d.titulo, ensino: d as Ensino }]);
      }
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível atualizar o conhecimento agora.');
    } finally { setPensando(false); }
  };

  const enviar = async () => {
    const t = texto.trim();
    if (!t || pensando) return;
    setTexto('');
    if (modo === 'ensinar') {
      const lista = [...msgs, { id: novoId(), de: 'dono' as const, texto: t }];
      setMsgs(lista);
      await ensinar(t, lista);
      return;
    }
    const lista = [...msgs, { id: novoId(), de: 'cliente' as const, texto: t }];
    setMsgs(lista);
    await perguntar(lista);
  };

  const atualizarEnsino = (id: string, campos: Partial<Ensino>) =>
    setMsgs(ms => ms.map(x => x.id === id && x.ensino ? { ...x, ensino: { ...x.ensino, ...campos } } : x));

  const desfazerEnsino = async (m: Msg) => {
    const e = m.ensino;
    if (!e || e.desfeito) return;
    if (!(await showConfirm(e.acao === 'criar' ? `Apagar o assunto "${e.titulo}"?` : `Voltar "${e.titulo}" para como estava antes?`))) return;
    try {
      if (e.acao === 'criar' || !e.anterior) await excluirConhecimento(e.id);
      else {
        const historico = Array.isArray(e.campos?.historico) ? e.campos.historico.slice(1) : [];
        await salvarConhecimento({ id: e.id, tipo: 'ensinado', titulo: e.anterior.titulo, conteudo: e.anterior.conteudo, campos: { ...e.campos, historico } }, userName);
      }
      atualizarEnsino(m.id, { desfeito: true });
    } catch { showAlert('Não foi possível desfazer.'); }
  };

  const salvarEdicaoEnsino = async (m: Msg) => {
    const e = m.ensino;
    const novo = rascunhoEnsino.trim();
    if (!e || !novo) { showAlert('O texto não pode ficar vazio.'); return; }
    try {
      await salvarConhecimento({ id: e.id, tipo: 'ensinado', titulo: e.titulo, conteudo: novo }, userName);
      atualizarEnsino(m.id, { conteudo: novo });
      setEditandoEnsino(null);
    } catch { showAlert('Não foi possível salvar.'); }
  };

  const atualizarPdv = async (m: Msg) => {
    const p = m.ensino?.produto;
    if (!p) return;
    const fmt = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    if (!(await showConfirm(`Mudar o preço de "${p.nome}" no PDV de ${fmt(p.precoAtual)} para ${fmt(p.precoNovo)}?`))) return;
    const { error } = await supabase.from('produtos').update({ sale_price: p.precoNovo }).eq('id', p.id);
    if (error) { showAlert('Não foi possível atualizar o PDV.'); return; }
    atualizarEnsino(m.id, { pdvAtualizado: true });
  };

  // Gera de novo a resposta da IA (corta a conversa nela).
  const refazer = async (id: string) => {
    const i = msgs.findIndex(m => m.id === id);
    if (i < 1 || pensando) return;
    const lista = msgs.slice(0, i);
    setMsgs(lista);
    await perguntar(lista);
  };

  const salvarEdicao = async (m: Msg) => {
    const novo = rascunho.trim();
    if (!novo) { showAlert('A resposta não pode ficar vazia.'); return; }
    const i = msgs.findIndex(x => x.id === m.id);
    const pergunta = [...msgs.slice(0, i)].reverse().find(x => x.de === 'cliente')?.texto || '';
    setSalvando(true);
    try {
      let exemploId = m.exemploId;
      if (pergunta) {
        // Mesmo exemplo se editar de novo a mesma resposta (não duplica).
        exemploId = await salvarConhecimento({ id: exemploId, tipo: 'exemplo', titulo: pergunta, conteudo: novo, campos: { origem: 'simulador' } }, userName || 'Simulador');
      }
      setMsgs(ms => ms.map(x => x.id === m.id ? { ...x, texto: novo, editada: true, exemploId } : x));
      setEditando(null);
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível salvar a correção.');
    } finally { setSalvando(false); }
  };

  const desfazerExemplo = async (m: Msg) => {
    if (!m.exemploId || !(await showConfirm('Apagar o exemplo salvo desta correção? A IA deixa de usar essa resposta como modelo.'))) return;
    try {
      await excluirConhecimento(m.exemploId);
      setMsgs(ms => ms.map(x => x.id === m.id ? { ...x, exemploId: undefined } : x));
    } catch { showAlert('Não foi possível apagar o exemplo.'); }
  };

  const recomecar = async () => {
    if (msgs.length && !(await showConfirm('Começar uma conversa de teste nova? As correções salvas continuam no Conhecimento.'))) return;
    setMsgs([]); setEditando(null);
  };

  return (
    <GlassCard className="p-0 overflow-hidden border border-emerald-500/30">
      {/* topo */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-white/10 bg-emerald-950/30">
        <Sparkles size={16} className="text-emerald-300" />
        <div className="mr-auto">
          <p className="text-sm font-black uppercase tracking-wider text-white">Conversa de teste com o Agente</p>
          <p className="text-[11px] text-white/50">Igual ao WhatsApp, mas não envia nada. <b className="text-white/70">Perguntar</b>: você é o cliente. <b className="text-white/70">Ensinar</b>: conte uma novidade e o Robozinho atualiza o que sabe.</p>
        </div>
        <label className="flex items-center gap-1.5 h-8 px-2 rounded-lg bg-white/5 border border-white/10">
          <UserRound size={12} className="text-white/40" />
          <input value={nome} onChange={e => setNome(e.target.value)} className="bg-transparent text-xs text-white outline-none w-28" placeholder="Nome do cliente" aria-label="Nome do cliente" />
        </label>
        <button type="button" onClick={() => setFechado(v => !v)} title="Testar como se a loja estivesse fechada"
          className={cn('h-8 px-2.5 rounded-lg border text-[11px] font-bold flex items-center gap-1', fechado ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200' : 'bg-white/5 border-white/10 text-white/60')}>
          <Moon size={12} /> {fechado ? 'Loja fechada' : 'Horário real'}
        </button>
        <button type="button" onClick={recomecar} className="h-8 px-2.5 rounded-lg border border-white/10 bg-white/5 text-[11px] font-bold text-white/60 hover:text-white flex items-center gap-1">
          <RotateCcw size={12} /> Nova conversa
        </button>
      </div>

      {/* mensagens */}
      <div className="h-[440px] overflow-y-auto px-3 py-4 space-y-3 bg-[#0b141a]">
        {!msgs.length && (
          <div className="h-full flex flex-col items-center justify-center text-center text-white/40 gap-2 px-6">
            <Sparkles size={22} />
            <p className="text-sm">Perguntar: escreva como se fosse um cliente no WhatsApp.</p>
            <p className="text-[11px]">Ex.: "Oi, quanto fica um banner 1x2?" · "Vocês fazem adesivo para carro?"</p>
            <p className="text-sm mt-2">Ensinar: conte uma novidade para o Robozinho.</p>
            <p className="text-[11px]">Ex.: "Só começamos a arte depois da entrada de 50%."</p>
          </div>
        )}
        {msgs.map(m => m.de === 'cliente' ? (
          <div key={m.id} className="flex justify-end">
            <div className="max-w-[78%] rounded-2xl rounded-tr-sm bg-[#005c4b] text-white text-sm px-3 py-2 whitespace-pre-wrap">{m.texto}</div>
          </div>
        ) : m.de === 'dono' ? (
          <div key={m.id} className="flex justify-end">
            <div className="max-w-[78%] rounded-2xl rounded-tr-sm bg-amber-900/70 border border-amber-500/30 text-amber-50 text-sm px-3 py-2 whitespace-pre-wrap">
              <span className="block text-[10px] font-bold text-amber-300 mb-0.5 flex items-center gap-1"><GraduationCap size={11} /> Ensinando</span>
              {m.texto}
            </div>
          </div>
        ) : m.de === 'robo' ? (
          <div key={m.id} className="flex justify-start">
            <div className="max-w-[85%] rounded-2xl rounded-tl-sm bg-[#111b21] border border-amber-500/30 text-white text-sm px-3 py-2 whitespace-pre-wrap">
              <span className="block text-[10px] font-bold text-amber-300 mb-0.5 flex items-center gap-1"><Bot size={11} /> Robozinho precisa saber</span>
              {m.texto}
            </div>
          </div>
        ) : m.de === 'ensino' && m.ensino ? (
          <div key={m.id} className="flex justify-start">
            <div className={cn('w-full max-w-[92%] rounded-2xl bg-[#111b21] border p-3 space-y-2', m.ensino.desfeito ? 'border-white/10 opacity-60' : 'border-emerald-500/30')}>
              <p className="text-xs font-black text-emerald-300 flex items-center gap-1.5">
                <Pencil size={12} /> {m.ensino.desfeito ? 'Desfeito: ' : m.ensino.acao === 'criar' ? 'Aprendi um assunto novo: ' : 'Atualizei: '}{m.ensino.titulo}
              </p>
              {m.ensino.mudou.length > 0 && (
                <div className="space-y-1">
                  {m.ensino.mudou.map((x, i) => (
                    <p key={i} className="text-xs">
                      {x.antes && <span className="text-white/40 line-through mr-1.5">{x.antes}</span>}
                      {x.antes && <span className="text-white/30 mr-1.5">→</span>}
                      <span className="text-white font-bold">{x.depois}</span>
                    </p>
                  ))}
                </div>
              )}
              {editandoEnsino === m.id ? (
                <div className="space-y-1.5">
                  <textarea value={rascunhoEnsino} onChange={e => setRascunhoEnsino(e.target.value)} rows={3} autoFocus className="w-full bg-black/30 rounded-lg p-2 text-xs text-white outline-none resize-y" />
                  <div className="flex justify-end gap-1.5">
                    <button type="button" onClick={() => setEditandoEnsino(null)} className="h-7 px-2 rounded-lg text-[11px] font-bold text-white/60 border border-white/10 flex items-center gap-1"><X size={12} /> Cancelar</button>
                    <button type="button" onClick={() => salvarEdicaoEnsino(m)} className="h-7 px-2.5 rounded-lg text-[11px] font-bold text-slate-950 bg-emerald-400 flex items-center gap-1"><Check size={12} /> Salvar</button>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-white/60 whitespace-pre-wrap"><span className="text-white/40">Fica assim: </span>{m.ensino.conteudo}</p>
              )}
              {m.ensino.manteve.length > 0 && <p className="text-[10px] text-white/40">Mantido: {m.ensino.manteve.join(' · ')}</p>}
              {!m.ensino.desfeito && editandoEnsino !== m.id && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button type="button" onClick={() => desfazerEnsino(m)} className="h-7 px-2 rounded-lg text-[11px] font-bold text-white/70 hover:text-white border border-white/10 flex items-center gap-1"><Undo2 size={12} /> Desfazer</button>
                  <button type="button" onClick={() => { setEditandoEnsino(m.id); setRascunhoEnsino(m.ensino!.conteudo); }} className="h-7 px-2 rounded-lg text-[11px] font-bold text-white/70 hover:text-white border border-white/10 flex items-center gap-1"><Pencil size={12} /> Editar</button>
                  {m.ensino.produto && (
                    m.ensino.pdvAtualizado
                      ? <span className="h-7 px-2 rounded-lg text-[11px] font-bold text-emerald-300 border border-emerald-500/30 flex items-center gap-1"><Check size={12} /> PDV atualizado</span>
                      : <button type="button" onClick={() => atualizarPdv(m)} className="h-7 px-2 rounded-lg text-[11px] font-bold text-emerald-300 hover:text-emerald-200 border border-emerald-500/40 flex items-center gap-1"><Store size={12} /> Atualizar no PDV ({m.ensino.produto.nome})</button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div key={m.id} className="flex justify-start">
            <div className="max-w-[85%] space-y-1">
              {editando === m.id ? (
                <div className="rounded-2xl rounded-tl-sm bg-[#202c33] border border-emerald-400/50 p-2 space-y-2">
                  <textarea value={rascunho} onChange={e => setRascunho(e.target.value)} rows={Math.min(10, Math.max(3, rascunho.split('\n').length + 1))} autoFocus
                    className="w-full min-w-[260px] bg-black/20 rounded-lg p-2 text-sm text-white outline-none resize-y" />
                  <p className="text-[10px] text-white/40 flex items-center gap-1"><GraduationCap size={11} /> Vai virar um exemplo no Conhecimento para a IA responder assim.</p>
                  <div className="flex justify-end gap-1.5">
                    <button type="button" onClick={() => setEditando(null)} className="h-7 px-2 rounded-lg text-[11px] font-bold text-white/60 hover:text-white border border-white/10 flex items-center gap-1"><X size={12} /> Cancelar</button>
                    <button type="button" onClick={() => salvarEdicao(m)} disabled={salvando} className="h-7 px-2.5 rounded-lg text-[11px] font-bold text-slate-950 bg-emerald-400 hover:bg-emerald-300 flex items-center gap-1">
                      {salvando ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Salvar e ensinar
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl rounded-tl-sm bg-[#202c33] text-white text-sm px-3 py-2 whitespace-pre-wrap">{m.texto}</div>
              )}
              {/* o que mais o Agente faria */}
              <div className="flex flex-wrap items-center gap-1 pl-1">
                {m.info?.encaminharHumano && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-500/30">Passaria para a equipe</span>}
                {m.info?.linkPagamento && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-200 border border-sky-500/30">Mandaria link de pagamento</span>}
                {m.info?.agendamento && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-500/30">Agendaria: {m.info.agendamento.tipo || ''} {m.info.agendamento.inicio || ''}</span>}
                {m.info?.dadosCliente && Object.keys(m.info.dadosCliente).length > 0 && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/5 text-white/60 border border-white/10" title={JSON.stringify(m.info.dadosCliente)}>Anotou dados do cliente</span>}
                {m.info?.referencias && m.info.referencias.length > 0 && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-primary-500/10 text-primary-200 border border-primary-500/30 cursor-help"
                    title={m.info.referencias.map(r => `${r.data ? r.data + ': ' : ''}${r.texto}`).join('\n\n')}>
                    Consultou {m.info.referencias.length} resposta{m.info.referencias.length > 1 ? 's' : ''} recente{m.info.referencias.length > 1 ? 's' : ''} da loja
                  </span>
                )}
                {m.info?.ensinados && m.info.ensinados.length > 0 && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-200 border border-emerald-500/30">Usou: {m.info.ensinados.join(', ')}</span>
                )}
                {m.editada && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-200 border border-emerald-500/30">Corrigida{m.exemploId ? ' · salva como exemplo' : ''}</span>}
                {editando !== m.id && (
                  <>
                    <button type="button" onClick={() => { setEditando(m.id); setRascunho(m.texto); }} className="text-[10px] font-bold text-white/50 hover:text-white flex items-center gap-0.5 px-1"><Pencil size={10} /> Editar</button>
                    <button type="button" onClick={() => refazer(m.id)} disabled={pensando} className="text-[10px] font-bold text-white/50 hover:text-white flex items-center gap-0.5 px-1"><RefreshCw size={10} /> Gerar de novo</button>
                    {m.exemploId && <button type="button" onClick={() => desfazerExemplo(m)} className="text-[10px] font-bold text-white/40 hover:text-rose-300 flex items-center gap-0.5 px-1"><Trash2 size={10} /> Apagar exemplo</button>}
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
        {pensando && (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-tl-sm bg-[#202c33] text-white/60 text-xs px-3 py-2 flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" /> digitando...</div>
          </div>
        )}
        <div ref={fim} />
      </div>

      {/* campo: Perguntar (você é o cliente) ou Ensinar (novidade para o Robozinho) */}
      <div className="px-3 pt-2.5 pb-[calc(env(safe-area-inset-bottom,0px)+0.625rem)] border-t border-white/10 bg-[#202c33] space-y-2">
        <div className="flex gap-1 p-1 rounded-xl bg-[#111b21]">
          <button type="button" onClick={() => { setModo('perguntar'); setPendente(null); }}
            className={cn('flex-1 h-8 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors', modo === 'perguntar' ? 'bg-emerald-600 text-white' : 'text-white/50 hover:text-white')}>
            <MessageCircleQuestion size={13} /> Perguntar
          </button>
          <button type="button" onClick={() => setModo('ensinar')}
            className={cn('flex-1 h-8 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors', modo === 'ensinar' ? 'bg-amber-700 text-amber-50' : 'text-white/50 hover:text-white')}>
            <GraduationCap size={13} /> Ensinar
          </button>
        </div>
        <div className="flex items-end gap-2">
        <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={1}
          placeholder={modo === 'ensinar' ? (pendente ? 'Responda ao Robozinho...' : 'Escreva a novidade (ex.: o cartão de visita agora é R$ 300 à vista)...') : 'Mensagem do cliente...'}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviar(); } }}
          className={cn('flex-1 rounded-xl px-3 py-2 text-sm text-white outline-none resize-none max-h-32', modo === 'ensinar' ? 'bg-amber-950/60 border border-amber-500/30' : 'bg-[#2a3942]')} />
        <button type="button" onClick={enviar} disabled={pensando || !texto.trim()} aria-label="Enviar"
          className={cn('h-10 w-10 rounded-full disabled:opacity-40 text-slate-950 flex items-center justify-center shrink-0', modo === 'ensinar' ? 'bg-amber-400 hover:bg-amber-300' : 'bg-emerald-500 hover:bg-emerald-400')}>
          {pensando ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
        </button>
        </div>
      </div>
    </GlassCard>
  );
};
