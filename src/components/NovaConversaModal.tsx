// "Nova conversa" no estilo do WhatsApp: busca por nome/telefone, "Novo contato" (número novo),
// "Contatos frequentes" (conversas mais recentes) e todos os contatos do sistema em ordem alfabética
// (leads do funil + clientes cadastrados, inclusive quem só comprou no caixa), com índice A–Z ao lado.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Search, UserPlus, User, Loader2, ArrowLeft, MessageCircle } from 'lucide-react';
import { supabase } from '../supabase';
import { fetchAllRows } from '../lib/fetchAllRows';

export interface ContatoConversa { chave: string; nome: string; telefone: string; foto?: string | null; ultimaMensagem?: string | null }

const LETRAS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const letraDe = (nome: string) => { const c = semAcento(nome.trim().charAt(0).toUpperCase()); return /[A-Z]/.test(c) ? c : '#'; };
const final8 = (t: string) => String(t || '').replace(/\D/g, '').slice(-8);
const formatarTelefone = (t: string) => {
  const d = String(t || '').replace(/\D/g, '');
  const n = d.startsWith('55') && d.length >= 12 ? d.slice(2) : d;
  if (n.length === 11) return `(${n.slice(0, 2)}) ${n.slice(2, 7)}-${n.slice(7)}`;
  if (n.length === 10) return `(${n.slice(0, 2)}) ${n.slice(2, 6)}-${n.slice(6)}`;
  return t;
};

const Avatar: React.FC<{ c: ContatoConversa }> = ({ c }) => (
  c.foto
    ? <img src={c.foto} alt="" className="w-11 h-11 rounded-full object-cover shrink-0" referrerPolicy="no-referrer" onError={(e) => { (e.currentTarget as HTMLElement).style.visibility = 'hidden'; }} />
    : <div className="w-11 h-11 rounded-full bg-[#3b2523] flex items-center justify-center shrink-0"><User size={20} className="text-[#f4a99b]" /></div>
);

const Linha: React.FC<{ c: ContatoConversa; onClick: () => void; ultimo?: boolean }> = ({ c, onClick, ultimo }) => (
  <button type="button" onClick={onClick} className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-white/5 active:bg-white/10 cursor-pointer">
    <Avatar c={c} />
    <div className={`flex-1 min-w-0 py-1 ${ultimo ? '' : 'border-b border-white/10'}`}>
      <div className="text-[16px] text-white truncate">{c.nome}</div>
      <div className="text-[13px] text-[#8696a0] truncate">{formatarTelefone(c.telefone)}</div>
    </div>
  </button>
);

export const NovaConversaModal: React.FC<{
  leads: ContatoConversa[];          // contatos do funil (já carregados nas Conversas), mais recentes primeiro
  companyId?: string;
  onFechar: () => void;
  onEscolher: (telefone: string, nome: string) => Promise<void> | void;
}> = ({ leads, companyId, onFechar, onEscolher }) => {
  const [busca, setBusca] = useState('');
  const [clientes, setClientes] = useState<ContatoConversa[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [abrindo, setAbrindo] = useState<string | null>(null);
  const [novoContato, setNovoContato] = useState(false);
  const [novoTel, setNovoTel] = useState('');
  const [novoNome, setNovoNome] = useState('');
  const listaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const { data } = await fetchAllRows((from, to) => {
          let q = supabase.from('clientes').select('id, nome, full_name, name, telefone, phone').order('id');
          if (companyId) q = q.or(`company_id.eq.${companyId},company_id.is.null`);
          return q.range(from, to);
        });
        if (!vivo) return;
        setClientes((data || []).map((c: any) => ({
          chave: `c-${c.id}`, nome: String(c.nome || c.full_name || c.name || '').trim(), telefone: String(c.telefone || c.phone || ''),
        })).filter((c: ContatoConversa) => final8(c.telefone).length === 8));
      } catch { /* sem clientes: fica só com os leads */ } finally { if (vivo) setCarregando(false); }
    })();
    return () => { vivo = false; };
  }, [companyId]);

  // Todos os contatos, sem repetir telefone (lead tem prioridade: tem foto e nome do WhatsApp).
  const todos = useMemo(() => {
    const vistos = new Set<string>();
    const lista: ContatoConversa[] = [];
    for (const c of [...leads, ...clientes]) {
      const k = final8(c.telefone);
      if (!k || vistos.has(k)) continue;
      vistos.add(k);
      lista.push({ ...c, nome: c.nome || formatarTelefone(c.telefone) });
    }
    return lista.sort((a, b) => semAcento(a.nome).localeCompare(semAcento(b.nome), 'pt-BR'));
  }, [leads, clientes]);

  const termo = semAcento(busca.trim().toLowerCase());
  const digitosBusca = busca.replace(/\D/g, '');
  const filtrados = useMemo(() => {
    if (!termo) return todos;
    return todos.filter((c) => semAcento(c.nome.toLowerCase()).includes(termo)
      || (digitosBusca.length >= 3 && c.telefone.replace(/\D/g, '').includes(digitosBusca)));
  }, [todos, termo, digitosBusca]);

  const frequentes = useMemo(() => leads.slice(0, 5), [leads]);
  const porLetra = useMemo(() => {
    const m = new Map<string, ContatoConversa[]>();
    for (const c of filtrados) { const l = letraDe(c.nome); m.set(l, [...(m.get(l) || []), c]); }
    return m;
  }, [filtrados]);

  const escolher = async (telefone: string, nome: string) => {
    if (abrindo) return;
    setAbrindo(telefone);
    try { await onEscolher(telefone, nome); } finally { setAbrindo(null); }
  };
  const irParaLetra = (l: string) => {
    const alvo = listaRef.current?.querySelector(`[data-letra="${l}"]`) as HTMLElement | null;
    if (alvo && listaRef.current) listaRef.current.scrollTo({ top: alvo.offsetTop - 8, behavior: 'smooth' });
  };

  // Número digitado que ainda não é contato: oferece "Conversar com ..."
  const numeroNovo = digitosBusca.length >= 10 && !todos.some((c) => final8(c.telefone) === final8(digitosBusca));

  return createPortal(
    <div className="fixed inset-0 z-[300] bg-black/70 flex items-end sm:items-center justify-center tela-visivel area-segura-modal" onClick={onFechar}>
      <div className="relative w-full sm:w-[440px] h-[94dvh] sm:h-[86vh] bg-[#1c1c1e] rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden text-white" onClick={(e) => e.stopPropagation()}>
        {/* Topo */}
        <div className="flex items-center justify-center relative px-4 pt-5 pb-3 shrink-0">
          {novoContato && (
            <button type="button" onClick={() => setNovoContato(false)} className="absolute left-4 w-10 h-10 rounded-full bg-white/10 flex items-center justify-center cursor-pointer" title="Voltar"><ArrowLeft size={20} /></button>
          )}
          <h3 className="text-[19px] font-bold">{novoContato ? 'Novo contato' : 'Nova conversa'}</h3>
          <button type="button" onClick={onFechar} className="absolute right-4 w-10 h-10 rounded-full bg-white/10 flex items-center justify-center cursor-pointer" title="Fechar"><X size={20} /></button>
        </div>

        {novoContato ? (
          <div className="px-4 pt-2 flex flex-col gap-3">
            <label className="text-xs text-[#8696a0]">Número de WhatsApp (com DDD)</label>
            <input autoFocus inputMode="tel" value={novoTel} onChange={(e) => setNovoTel(e.target.value)} placeholder="Ex: 93 98417-5343"
              className="h-12 rounded-xl bg-black/40 border border-white/10 px-3.5 text-white placeholder:text-white/30 outline-none focus:border-emerald-500" />
            <label className="text-xs text-[#8696a0]">Nome (opcional)</label>
            <input value={novoNome} onChange={(e) => setNovoNome(e.target.value)} placeholder="Nome ou empresa"
              className="h-12 rounded-xl bg-black/40 border border-white/10 px-3.5 text-white placeholder:text-white/30 outline-none focus:border-emerald-500" />
            <button type="button" disabled={novoTel.replace(/\D/g, '').length < 10 || !!abrindo} onClick={() => escolher(novoTel, novoNome.trim())}
              className="h-12 rounded-xl bg-emerald-500 text-black font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 mt-1">
              {abrindo ? <Loader2 size={18} className="animate-spin" /> : <MessageCircle size={18} />} Iniciar conversa
            </button>
            <p className="text-[11px] text-white/40">Se o número ainda não estiver no funil, ele entra como novo lead.</p>
          </div>
        ) : (
          <>
            <div className="px-4 pb-3 shrink-0">
              <div className="relative flex items-center">
                <Search size={18} className="absolute left-3.5 text-[#8696a0]" />
                <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome ou telefone"
                  className="w-full h-11 rounded-full bg-black/30 border border-white/10 pl-10 pr-9 text-[15px] text-white placeholder:text-[#8696a0] outline-none focus:border-white/25" />
                {busca && <button type="button" onClick={() => setBusca('')} className="absolute right-3 text-[#8696a0] cursor-pointer"><X size={16} /></button>}
              </div>
            </div>

            <div ref={listaRef} className="flex-1 overflow-y-auto pb-8 pr-5 relative">
              {!termo && (
                <div className="mx-4 rounded-2xl bg-white/[0.06] overflow-hidden mb-5">
                  <button type="button" onClick={() => setNovoContato(true)} className="w-full flex items-center gap-4 px-4 py-3.5 hover:bg-white/5 cursor-pointer">
                    <UserPlus size={24} className="text-white/90 shrink-0" /><span className="text-[16px]">Novo contato</span>
                  </button>
                </div>
              )}

              {numeroNovo && (
                <div className="mx-4 rounded-2xl bg-white/[0.06] overflow-hidden mb-5">
                  <button type="button" onClick={() => escolher(digitosBusca, '')} className="w-full flex items-center gap-4 px-4 py-3.5 hover:bg-white/5 cursor-pointer">
                    <MessageCircle size={22} className="text-emerald-400 shrink-0" />
                    <span className="text-[16px]">Conversar com {formatarTelefone(digitosBusca)}</span>
                    {abrindo === digitosBusca && <Loader2 size={16} className="animate-spin ml-auto" />}
                  </button>
                </div>
              )}

              {!termo && frequentes.length > 0 && (
                <>
                  <div className="px-7 pb-2 text-[15px] font-semibold text-[#8696a0]">Contatos frequentes</div>
                  <div className="mx-4 rounded-2xl bg-white/[0.06] overflow-hidden mb-5">
                    {frequentes.map((c, k) => <Linha key={`f-${c.chave}`} c={c} ultimo={k === frequentes.length - 1} onClick={() => escolher(c.telefone, c.nome)} />)}
                  </div>
                </>
              )}

              {!termo && <div className="px-7 pb-2 text-[15px] font-semibold text-[#8696a0]">Contatos do sistema</div>}
              {carregando && <div className="flex justify-center py-6 text-[#8696a0]"><Loader2 size={20} className="animate-spin" /></div>}
              {!carregando && filtrados.length === 0 && !numeroNovo && (
                <div className="px-7 py-6 text-[#8696a0] text-sm">Nenhum contato encontrado.</div>
              )}
              {LETRAS.filter((l) => porLetra.has(l)).map((l) => (
                <div key={l} data-letra={l}>
                  <div className="px-7 pt-2 pb-1.5 text-[15px] font-semibold text-[#8696a0]">{l}</div>
                  <div className="mx-4 rounded-2xl bg-white/[0.06] overflow-hidden mb-3">
                    {porLetra.get(l)!.map((c, k, arr) => <Linha key={c.chave} c={c} ultimo={k === arr.length - 1} onClick={() => escolher(c.telefone, c.nome)} />)}
                  </div>
                </div>
              ))}
            </div>

            {/* Índice A–Z */}
            {!termo && (
              <div className="absolute right-1 top-1/2 -translate-y-1/2 flex flex-col items-center select-none">
                {LETRAS.map((l) => (
                  <button key={l} type="button" onClick={() => irParaLetra(l)}
                    className={`text-[10px] sm:text-[11px] font-bold leading-[15px] px-1 cursor-pointer ${porLetra.has(l) ? 'text-white/80' : 'text-white/25'}`}>{l}</button>
                ))}
              </div>
            )}
          </>
        )}

        {abrindo && (
          <div className="absolute inset-0 bg-black/40 flex items-center justify-center"><Loader2 size={28} className="animate-spin text-white" /></div>
        )}
      </div>
    </div>,
    document.body,
  );
};
