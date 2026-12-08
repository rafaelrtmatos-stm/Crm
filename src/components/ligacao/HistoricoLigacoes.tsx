// Histórico de ligações recebidas no WhatsApp: botão de telefone no topo (ao lado do sino).
// Agrupa por contato (nome, quantas vezes, última hora); tocar no contato mostra os horários.
// Fonte: robozinho_knowledge tipo 'ligacao' (gravadas por api/_lib/ligacao.js), últimos 30 dias —
// inclui número oculto (agrupado pelo id escondido, "Ligação de contato desconhecido").
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Phone, PhoneMissed, PhoneIncoming, ChevronDown, MessageCircle, Loader2 } from 'lucide-react';
import { supabase } from '../../supabase';
import { cn } from '../SharedUI';
import { fmtTel, fmtHora } from './LigacaoBanner';

type Grupo = { chave: string; phone: string; nome: string; vezes: number[]; perdidas: number[] }; // vezes = timestamps (mais recente primeiro)
const CHAVE_VISTO = 'rpro_ligacoes_vistas_em';
// "Já vi as ligações até tal hora" também fica no servidor (robozinho_knowledge tipo 'ligacoes_vistas', uma linha
// por usuário), para valer em todos os aparelhos: antes ficava só no navegador e as chamadas voltavam como novas.
const TIPO_VISTO = 'ligacoes_vistas';
async function lerVistoServidor(userId?: string): Promise<number> {
  if (!userId) return 0;
  const { data } = await supabase.from('robozinho_knowledge').select('campos')
    .eq('company_id', 'rafa-arts').eq('tipo', TIPO_VISTO).eq('titulo', userId).limit(1).maybeSingle();
  return Number((data as any)?.campos?.em || 0);
}
async function gravarVistoServidor(userId: string | undefined, em: number) {
  if (!userId) return;
  const { data } = await supabase.from('robozinho_knowledge').select('id')
    .eq('company_id', 'rafa-arts').eq('tipo', TIPO_VISTO).eq('titulo', userId).limit(1).maybeSingle();
  if ((data as any)?.id) {
    await supabase.from('robozinho_knowledge').update({ campos: { em }, updated_at: new Date().toISOString() }).eq('id', (data as any).id);
  } else {
    await supabase.from('robozinho_knowledge').insert({ company_id: 'rafa-arts', tipo: TIPO_VISTO, status: 'approved', titulo: userId, conteudo: '', campos: { em } });
  }
}

const rotuloDia = (ms: number) => {
  const d = new Date(ms); const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const dia = new Date(d); dia.setHours(0, 0, 0, 0);
  const diff = Math.round((hoje.getTime() - dia.getTime()) / 86400000);
  return diff === 0 ? 'Hoje' : diff === 1 ? 'Ontem' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
};

export const HistoricoLigacoes = ({ onAbrirConversa, userId }: { onAbrirConversa: (phone: string, nome: string) => void; userId?: string }) => {
  const [aberto, setAberto] = useState(false);
  const [grupos, setGrupos] = useState<Grupo[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [expandido, setExpandido] = useState<string | null>(null);
  const [novas, setNovas] = useState(0);          // chamadas PERDIDAS desde a última vez que abriu
  const [tocando, setTocando] = useState<string | null>(null); // id da ligação tocando agora
  const ref = useRef<HTMLDivElement>(null);
  // Painel por portal + fixed (igual ao sino): dentro do topo ele saía pela esquerda no celular e ficava cortado.
  const painelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!aberto) return;
    const calcular = () => {
      const btn = ref.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const margem = 12;
      const largura = Math.min(340, window.innerWidth - margem * 2);
      const left = Math.min(Math.max(margem, r.right - largura), window.innerWidth - largura - margem);
      const top = r.bottom + 8;
      const alturaTela = window.visualViewport?.height || window.innerHeight;
      setPos({ top, left, width: largura, maxHeight: Math.max(180, alturaTela - top - margem - 44) });
    };
    calcular();
    window.addEventListener('resize', calcular);
    window.visualViewport?.addEventListener('resize', calcular);
    return () => { window.removeEventListener('resize', calcular); window.visualViewport?.removeEventListener('resize', calcular); };
  }, [aberto]);

  const carregar = async () => {
    setCarregando(true);
    try {
      const desde = new Date(Date.now() - 30 * 86400000).toISOString();
      const { data } = await supabase.from('robozinho_knowledge').select('titulo, campos, created_at')
        .eq('company_id', 'rafa-arts').eq('tipo', 'ligacao').gte('created_at', desde)
        .order('created_at', { ascending: false }).limit(500);
      const mapa = new Map<string, Grupo>();
      const contadas = new Set<string>(); // a mesma ligação pode ter mais de um registro
      for (const r of (data || []) as any[]) {
        if (contadas.has(r.titulo)) continue;
        contadas.add(r.titulo);
        const phone = String(r.campos?.phone || '');
        const chave = phone || `lid:${r.campos?.lid || '?'}`;
        const g = mapa.get(chave) || { chave, phone, nome: '', vezes: [], perdidas: [] };
        const t = Date.parse(r.campos?.em || r.created_at);
        g.vezes.push(t);
        // Perdida = acabou sem ser atendida (o fim chega da Evolution; a que ainda toca não conta).
        if (r.campos?.status === 'encerrada' && !r.campos?.atendida) g.perdidas.push(t);
        mapa.set(chave, g);
      }
      const phones = [...mapa.values()].map(g => g.phone).filter(Boolean);
      if (phones.length) {
        const { data: leads } = await supabase.from('leads').select('phone, contact_name, full_name, whatsapp_name')
          .eq('company_id', 'rafa-arts').in('phone', phones);
        for (const l of (leads || []) as any[]) {
          const g = mapa.get(l.phone);
          if (g && !g.nome) g.nome = (l.contact_name || l.full_name || l.whatsapp_name || '').trim();
        }
      }
      const lista = [...mapa.values()];
      setGrupos(lista);
      const vistoServidor = await lerVistoServidor(userId).catch(() => 0);
      const visto = Math.max(Number(localStorage.getItem(CHAVE_VISTO) || 0), vistoServidor);
      if (vistoServidor > Number(localStorage.getItem(CHAVE_VISTO) || 0)) { try { localStorage.setItem(CHAVE_VISTO, String(vistoServidor)); } catch { /* */ } }
      setNovas(lista.reduce((n, g) => n + g.perdidas.filter(t => t > visto).length, 0));
    } finally { setCarregando(false); }
  };

  // Contador de ligações novas: carrega ao abrir o CRM e a cada ligação nova.
  useEffect(() => {
    carregar();
    const canal = supabase.channel(`historico-ligacoes-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'robozinho_knowledge', filter: 'company_id=eq.rafa-arts' },
        (p: any) => {
          if (p.new?.tipo === TIPO_VISTO) { if (p.new?.titulo === userId) carregar(); return; } // visto em outro aparelho
          if (p.new?.tipo !== 'ligacao') return;
          const c = p.new.campos || {};
          if (c.status === 'tocando' && Date.now() - (Date.parse(c.em) || Date.now()) < 120000) setTocando(String(p.new.titulo));
          if (c.status === 'encerrada') setTocando(t => (t === String(p.new.titulo) ? null : t)); // toque rápido: o fim chegou como registro novo
          carregar();
        })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'robozinho_knowledge', filter: 'company_id=eq.rafa-arts' },
        (p: any) => {
          if (p.new?.tipo === TIPO_VISTO) { if (p.new?.titulo === userId) carregar(); return; } // visto em outro aparelho
          if (p.new?.tipo !== 'ligacao' || p.new?.campos?.status !== 'encerrada') return;
          setTocando(t => (t === String(p.new.titulo) ? null : t));
          carregar();
        })
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Para de "tocar" sozinho em 60 s se o fim da ligação nunca chegar.
  useEffect(() => {
    if (!tocando) return;
    const t = setTimeout(() => setTocando(null), 60000);
    return () => clearTimeout(t);
  }, [tocando]);

  // Fecha ao clicar fora.
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: PointerEvent) => { const alvo = e.target as Node; if (ref.current?.contains(alvo) || painelRef.current?.contains(alvo)) return; setAberto(false); };
    document.addEventListener('pointerdown', fora, true);
    return () => document.removeEventListener('pointerdown', fora, true);
  }, [aberto]);

  const abrir = () => {
    const v = !aberto;
    setAberto(v);
    if (v) {
      const agora = Date.now();
      try { localStorage.setItem(CHAVE_VISTO, String(agora)); } catch { /* */ }
      setNovas(0);
      // Tira do celular as notificações de ligação que ficaram presas (elas só saíam tocando nelas).
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration().then((reg) => reg?.getNotifications())
          .then((lista) => (lista || []).filter((n) => String(n.tag || '').startsWith('ligacao-')).forEach((n) => n.close()))
          .catch(() => {});
      }
      gravarVistoServidor(userId, agora).catch(() => {}).finally(() => carregar());
    }
  };

  return (
    <div className="relative" ref={ref}>
      {/* Tocando: verde pulsando e "vibrando". Depois: vermelho com o número de chamadas perdidas (até abrir). */}
      <button type="button" onClick={abrir}
        title={tocando ? 'Ligação tocando agora' : novas > 0 ? `${novas} chamada(s) perdida(s)` : 'Ligações recebidas'}
        className={cn('relative p-2 rounded-full border active:scale-95 flex items-center justify-center transition-colors',
          tocando ? 'bg-emerald-500 border-emerald-300 text-slate-950 ligacao-vibrando'
            : novas > 0 ? 'bg-rose-500/20 border-rose-400/50 text-rose-300 hover:bg-rose-500/30'
            : 'bg-white/10 hover:bg-white/20 border-white/10 text-white')}>
        {tocando && <span className="absolute inset-0 rounded-full bg-emerald-400/60 animate-ping" />}
        {tocando ? <PhoneIncoming size={15} className="relative" /> : novas > 0 ? <PhoneMissed size={15} /> : <Phone size={15} />}
        {!tocando && novas > 0 && <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-[9px] font-black text-white flex items-center justify-center">{novas > 9 ? '9+' : novas}</span>}
      </button>
      <style>{`@keyframes ligacaoVibra { 0%,100% { transform: rotate(0) } 10%,30%,50% { transform: rotate(-14deg) } 20%,40%,60% { transform: rotate(14deg) } 70% { transform: rotate(0) } }
        .ligacao-vibrando { animation: ligacaoVibra 1s ease-in-out infinite; }`}</style>
      {aberto && pos && createPortal(
        <div ref={painelRef} className="fixed bg-[#1a2333]/95 backdrop-blur-3xl rounded-2xl shadow-2xl border border-white/10 p-2 z-[400] flex flex-col" style={{ top: pos.top, left: pos.left, width: pos.width }}>
          <p className="shrink-0 px-2 py-1.5 text-[10px] font-black uppercase tracking-widest text-white/50">Ligações recebidas · 30 dias</p>
          <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: pos.maxHeight }}>
            {carregando && !grupos.length && <p className="text-xs text-white/40 p-3 flex items-center gap-2"><Loader2 size={12} className="animate-spin" /> Carregando...</p>}
            {!carregando && !grupos.length && <p className="text-xs text-white/40 p-3">Nenhuma ligação ainda.</p>}
            {grupos.map(g => {
              const ab = expandido === g.chave;
              return (
                <div key={g.chave} className="rounded-xl hover:bg-white/5">
                  <button type="button" onClick={() => setExpandido(ab ? null : g.chave)} className="w-full flex items-center gap-2.5 px-2 py-2 text-left">
                    <div className={cn('w-8 h-8 rounded-full border flex items-center justify-center shrink-0', g.perdidas.includes(g.vezes[0]) ? 'bg-rose-500/15 border-rose-500/30 text-rose-300' : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300')}>{g.perdidas.includes(g.vezes[0]) ? <PhoneMissed size={13} /> : <Phone size={13} />}</div>
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs font-bold text-white truncate">{g.nome || (g.phone ? fmtTel(g.phone) : 'Ligação de contato desconhecido')}</span>
                      <span className="block text-[10px] text-white/45">{rotuloDia(g.vezes[0])} às {fmtHora(g.vezes[0])}</span>
                    </span>
                    {g.vezes.length > 1 && <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300">{g.vezes.length}x</span>}
                    <ChevronDown size={13} className={cn('text-white/40 transition-transform', ab && 'rotate-180')} />
                  </button>
                  {ab && (
                    <div className="pl-12 pr-2 pb-2 space-y-1">
                      {g.vezes.map((t, i) => <p key={i} className={cn('text-[11px]', g.perdidas.includes(t) ? 'text-rose-300/80' : 'text-white/60')}>{g.perdidas.includes(t) ? '📵' : '📞'} {rotuloDia(t)} às {fmtHora(t)}{g.perdidas.includes(t) ? ' · perdida' : ''}</p>)}
                      {g.phone ? <button type="button" onClick={() => { setAberto(false); onAbrirConversa(g.phone, g.nome); }}
                        className="mt-1.5 h-7 px-2.5 rounded-lg text-[10px] font-black uppercase tracking-wider bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1">
                        <MessageCircle size={11} /> Abrir conversa
                      </button> : <p className="text-[10px] text-white/35 pt-1">Não foi possível saber o número desta ligação.</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
