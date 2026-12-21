// PIN de acesso (6 números) para PDV e Financeiro — só no PC, só para admin e gerente.
// - Pede no primeiro acesso e de novo depois do tempo configurado sem mexer nessas telas (padrão 5 min;
//   trocar de aba conta como "sem mexer": voltar depois do tempo pede outra vez). O tempo é ajustável
//   em Configurações → Geral, no cartão do PIN, e fica salvo em robozinho_knowledge
//   (tipo 'pin_bloqueio_config', titulo 'tempo', campos.minutos).
// - Só a área da aba fica bloqueada (o menu lateral continua normal): conteúdo esmaecido e embaçado
//   atrás do cartão do PIN; fechando o cartão fica só o cadeado, que reabre o cartão.
// - Sem Enter: ao digitar o 6º número confere; certo entra, errado apaga e pede de novo.
// - O PIN fica no banco só como hash (tabela crm_pin_acesso, RPC verificar_pin_acesso). Sem PIN
//   cadastrado, nada bloqueia.
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Lock, X, Loader2 } from 'lucide-react';
import { supabase } from '../supabase';
import type { AppUser } from '../types';

const MINUTOS_PADRAO = 5;
let minutosBloqueio = MINUTOS_PADRAO;
const inatividadeMs = () => minutosBloqueio * 60 * 1000;

let tempoCarregado = false;
async function carregarTempoBloqueio() {
  if (tempoCarregado) return;
  tempoCarregado = true;
  const { data, error } = await supabase.from('robozinho_knowledge').select('campos')
    .eq('company_id', 'rafa-arts').eq('tipo', 'pin_bloqueio_config').eq('titulo', 'tempo').limit(1);
  const m = Number((data as any)?.[0]?.campos?.minutos);
  if (!error && Number.isFinite(m) && m >= 1 && m <= 240) { minutosBloqueio = m; versao++; avisar(); }
}

async function salvarTempoBloqueio(minutos: number): Promise<boolean> {
  const { data } = await supabase.from('robozinho_knowledge').select('id')
    .eq('company_id', 'rafa-arts').eq('tipo', 'pin_bloqueio_config').eq('titulo', 'tempo').limit(1);
  const id = (data as any)?.[0]?.id;
  const erro = id
    ? (await supabase.from('robozinho_knowledge').update({ campos: { minutos }, updated_at: new Date().toISOString() }).eq('id', id)).error
    : (await supabase.from('robozinho_knowledge').insert({ company_id: 'rafa-arts', tipo: 'pin_bloqueio_config', status: 'approved', titulo: 'tempo', conteudo: '', campos: { minutos } })).error;
  if (erro) return false;
  minutosBloqueio = minutos; versao++; avisar();
  return true;
}

// Estado compartilhado entre PDV e Financeiro (um PIN libera os dois), fora do React para sobreviver à troca de aba
const estado = { liberado: false, ultimaAtividade: 0 };
const ouvintes = new Set<() => void>();
const avisar = () => ouvintes.forEach((f) => f());
const assinar = (f: () => void) => { ouvintes.add(f); return () => ouvintes.delete(f); };
let versao = 0;
const lerVersao = () => versao;
const mudar = (liberado: boolean) => { estado.liberado = liberado; estado.ultimaAtividade = Date.now(); versao++; avisar(); };
const estaLiberado = () => estado.liberado && Date.now() - estado.ultimaAtividade < inatividadeMs();

let configuradoCache: boolean | null = null;

function ehComputador() {
  return typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)').matches;
}

export const PinGuard: React.FC<{ user: AppUser | null; children: React.ReactNode }> = ({ user, children }) => {
  useSyncExternalStore(assinar, lerVersao, lerVersao);
  const exige = !!user && (user.isAdmin || user.role === 'admin' || user.role === 'gerente') && ehComputador();
  const [configurado, setConfigurado] = useState<boolean | null>(configuradoCache);
  const [cartaoAberto, setCartaoAberto] = useState(true);
  const [, setTique] = useState(0);
  const areaRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (exige) void carregarTempoBloqueio(); }, [exige]);

  useEffect(() => {
    if (!exige || configuradoCache !== null) return;
    supabase.rpc('pin_acesso_configurado').then(({ data, error }) => {
      // Erro ao consultar: na dúvida, exige o PIN (não deixa aberto por falha de rede)
      configuradoCache = error ? true : !!data;
      setConfigurado(configuradoCache);
    });
  }, [exige]);

  const bloqueado = exige && configurado !== false && !estaLiberado();

  // Mexendo na tela: renova o tempo. Relógio: tranca quando passar do tempo configurado parado.
  useEffect(() => {
    if (!exige || bloqueado) return;
    const el = areaRef.current;
    const mexeu = () => { estado.ultimaAtividade = Date.now(); };
    el?.addEventListener('pointerdown', mexeu, true);
    el?.addEventListener('keydown', mexeu, true);
    el?.addEventListener('wheel', mexeu, { capture: true, passive: true });
    const relogio = setInterval(() => {
      if (!estaLiberado()) { estado.liberado = false; versao++; avisar(); }
    }, 10000);
    return () => {
      el?.removeEventListener('pointerdown', mexeu, true);
      el?.removeEventListener('keydown', mexeu, true);
      el?.removeEventListener('wheel', mexeu, true);
      clearInterval(relogio);
    };
  }, [exige, bloqueado]);

  // Ao voltar a bloquear, o cartão aparece de novo
  useEffect(() => { if (bloqueado) setCartaoAberto(true); }, [bloqueado]);
  // Re-render a cada 30 s para perceber a expiração mesmo sem eventos
  useEffect(() => { if (!exige) return; const t = setInterval(() => setTique((n) => n + 1), 30000); return () => clearInterval(t); }, [exige]);

  // A árvore é SEMPRE a mesma (bloqueado ou não): só mudam as classes e o cartão por cima.
  // Se trocasse a estrutura, o React desmontaria a tela ao digitar o PIN e ela perderia o que
  // já tinha (ex.: PDV aberto pela conversa perdia o cliente vinculado).
  return (
    <div className={bloqueado ? 'relative h-full min-h-[60vh]' : 'contents'}>
      {/* Bloqueado: conteúdo esmaecido e embaçado (com o cartão aberto) ou escondido (só o cadeado) */}
      <div
        ref={areaRef}
        aria-hidden={bloqueado || undefined}
        className={!bloqueado ? 'contents' : cartaoAberto ? 'pointer-events-none select-none blur-md opacity-30 h-full overflow-hidden' : 'hidden'}
      >
        {children}
      </div>
      {bloqueado && (
      <div className="absolute inset-0 z-30 flex items-center justify-center p-4">
        {cartaoAberto ? (
          <CartaoPin onFechar={() => setCartaoAberto(false)} onLiberar={() => mudar(true)} />
        ) : (
          <button
            type="button"
            onClick={() => setCartaoAberto(true)}
            className="flex flex-col items-center gap-3 text-white/70 hover:text-white cursor-pointer"
            title="Digitar o PIN"
          >
            <span className="w-20 h-20 rounded-full bg-white/5 border border-white/15 flex items-center justify-center shadow-xl">
              <Lock className="w-9 h-9" />
            </span>
            <span className="text-sm font-bold">Área bloqueada · clique para digitar o PIN</span>
          </button>
        )}
      </div>
      )}
    </div>
  );
};

const CartaoPin: React.FC<{ onFechar: () => void; onLiberar: () => void }> = ({ onFechar, onLiberar }) => {
  const [pin, setPin] = useState('');
  const [conferindo, setConferindo] = useState(false);
  const [erro, setErro] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const conferir = async (valor: string) => {
    setConferindo(true);
    const { data, error } = await supabase.rpc('verificar_pin_acesso', { p_pin: valor });
    setConferindo(false);
    if (!error && data === true) { onLiberar(); return; }
    setErro(true);
    setPin('');
    setTimeout(() => { setErro(false); inputRef.current?.focus(); }, 600);
  };

  const digitar = (v: string) => {
    if (conferindo) return;
    const so = v.replace(/\D/g, '').slice(0, 6);
    setPin(so);
    if (so.length === 6) void conferir(so);
  };

  return (
    <div
      className={`relative w-full max-w-xs rounded-3xl border border-white/15 bg-[#121826]/95 backdrop-blur-xl shadow-2xl p-6 text-center ${erro ? 'animate-[tremerPin_0.4s]' : ''}`}
      // largura por style: a regra global "* { max-width: 100% }" do index.css passa por cima do max-w-xs
      style={{ maxWidth: 320 }}
      onClick={() => inputRef.current?.focus()}
    >
      <style>{`@keyframes tremerPin{0%,100%{transform:translateX(0)}20%,60%{transform:translateX(-8px)}40%,80%{transform:translateX(8px)}}`}</style>
      <button type="button" onClick={(e) => { e.stopPropagation(); onFechar(); }} className="absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center text-white/50 hover:text-white hover:bg-white/10 cursor-pointer" aria-label="Fechar">
        <X className="w-4 h-4" />
      </button>
      <div className="w-14 h-14 mx-auto rounded-2xl bg-primary-500/15 border border-primary-500/30 flex items-center justify-center mb-3">
        <Lock className="w-7 h-7 text-primary-400" />
      </div>
      <h3 className="text-white font-black text-base">Digite o PIN</h3>
      <p className="text-white/50 text-xs mt-1">6 números · entra sozinho ao completar</p>
      <div className="flex justify-center gap-2.5 my-5">
        {Array.from({ length: 6 }).map((_, i) => (
          <span
            key={i}
            className={`w-4 h-4 rounded-full border-2 transition-all ${
              erro ? 'border-rose-500 bg-rose-500' : i < pin.length ? 'border-primary-400 bg-primary-400 scale-110' : 'border-white/30'
            }`}
          />
        ))}
      </div>
      <p className={`h-5 text-xs font-bold ${erro ? 'text-rose-400' : 'text-white/40'}`}>
        {erro ? 'PIN incorreto, tente de novo' : conferindo ? <Loader2 className="w-4 h-4 animate-spin inline" /> : ''}
      </p>
      {/* Campo real (invisível) recebe os números do teclado; os pontos acima mostram o progresso */}
      <input
        ref={inputRef}
        value={pin}
        onChange={(e) => digitar(e.target.value)}
        inputMode="numeric"
        autoComplete="one-time-code"
        type="password"
        maxLength={6}
        className="absolute opacity-0 pointer-events-none w-px h-px"
        aria-label="PIN de 6 números"
      />
    </div>
  );
};

/** Configurações → Geral: trocar o PIN (pede o atual). Só aparece para o admin. */
export const TrocarPinCard: React.FC<{ user: AppUser | null }> = ({ user }) => {
  const [atual, setAtual] = useState('');
  const [novo, setNovo] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [minutos, setMinutos] = useState(minutosBloqueio);
  const [msgTempo, setMsgTempo] = useState<{ ok: boolean; texto: string } | null>(null);
  const [salvandoTempo, setSalvandoTempo] = useState(false);
  useEffect(() => {
    let vivo = true;
    void carregarTempoBloqueio().then(() => { if (vivo) setMinutos(minutosBloqueio); });
    return () => { vivo = false; };
  }, []);
  if (!user?.isAdmin) return null;
  const salvarTempo = async () => {
    setSalvandoTempo(true); setMsgTempo(null);
    const ok = await salvarTempoBloqueio(minutos);
    setSalvandoTempo(false);
    setMsgTempo(ok
      ? { ok: true, texto: `Tempo salvo: bloqueia após ${minutos} min parado.` }
      : { ok: false, texto: 'Não foi possível salvar o tempo agora.' });
  };
  const so6 = (v: string) => v.replace(/\D/g, '').slice(0, 6);
  const salvar = async () => {
    setSalvando(true); setMsg(null);
    const { data, error } = await supabase.rpc('trocar_pin_acesso', { p_atual: atual || null, p_novo: novo, p_quem: user?.name || null });
    setSalvando(false);
    if (error) { setMsg({ ok: false, texto: 'Não foi possível trocar o PIN agora.' }); return; }
    if (data === 'ok') { setMsg({ ok: true, texto: 'PIN trocado! Vale no próximo bloqueio.' }); setAtual(''); setNovo(''); configuradoCache = true; return; }
    setMsg({ ok: false, texto: String(data || 'Não foi possível trocar o PIN.') });
  };
  const campo = 'h-11 w-full bg-white/5 border border-white/10 rounded-xl px-3 text-white text-lg tracking-[0.4em] font-mono focus:outline-none focus:border-primary-500';
  return (
    <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <div className="flex items-center gap-2">
        <Lock className="w-5 h-5 text-primary-400" />
        <h3 className="text-lg font-bold text-white tracking-tight uppercase italic">PIN do PDV e Financeiro</h3>
      </div>
      <p className="text-xs text-white/50">Um PIN de 6 números para todos (admin e gerente), pedido no PC ao abrir o PDV ou o Financeiro e depois de {minutos} min parado.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1"><span className="text-[11px] font-bold text-white/60 uppercase">PIN atual</span>
          <input type="password" inputMode="numeric" value={atual} onChange={(e) => setAtual(so6(e.target.value))} className={campo} /></label>
        <label className="space-y-1"><span className="text-[11px] font-bold text-white/60 uppercase">PIN novo</span>
          <input type="password" inputMode="numeric" value={novo} onChange={(e) => setNovo(so6(e.target.value))} className={campo} /></label>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" disabled={salvando || novo.length !== 6} onClick={salvar}
          className="h-10 px-5 rounded-xl bg-primary-500 hover:bg-primary-400 disabled:opacity-40 text-slate-950 font-black text-xs uppercase cursor-pointer">
          {salvando ? 'Salvando...' : 'Trocar PIN'}
        </button>
        {msg && <span className={`text-xs font-bold ${msg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{msg.texto}</span>}
      </div>
      <div className="border-t border-white/10 pt-4 space-y-2">
        <span className="text-[11px] font-bold text-white/60 uppercase">Bloquear após (minutos sem mexer)</span>
        <div className="flex items-center gap-3 flex-wrap">
          <select value={minutos} onChange={(e) => setMinutos(Number(e.target.value))}
            className="h-10 bg-white/5 border border-white/10 rounded-xl px-3 text-white focus:outline-none focus:border-primary-500 cursor-pointer">
            {[1, 2, 5, 10, 15, 20, 30, 60].map((m) => <option key={m} value={m} className="bg-slate-900">{m} min</option>)}
          </select>
          <button type="button" disabled={salvandoTempo} onClick={salvarTempo}
            className="h-10 px-5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-40 text-white font-black text-xs uppercase cursor-pointer">
            {salvandoTempo ? 'Salvando...' : 'Salvar tempo'}
          </button>
          {msgTempo && <span className={`text-xs font-bold ${msgTempo.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{msgTempo.texto}</span>}
        </div>
      </div>
    </div>
  );
};
