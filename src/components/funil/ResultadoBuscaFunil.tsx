// Pesquisa do funil (CRM): em vez de filtrar as colunas, mostra UMA lista:
//   CONTATOS  — leads cujo nome ou telefone tem o termo (um por lead, com a etapa)
//   ────────
//   MENSAGENS — cada mensagem com o termo (crm_messages), com de qual lead é e a etapa
// Tocar abre a conversa do lead (na mensagem, já posicionada nela).
import React, { useEffect, useMemo, useState } from 'react';
import { Users, MessageSquare, ChevronRight, Loader2 } from 'lucide-react';
import { supabase } from '../../supabase';
import { AvatarPhoto, cn } from '../SharedUI';

type LeadLike = {
  id: string; phone?: string | null; fullName?: string | null; contactName?: string | null; whatsappName?: string | null;
  photoUrl?: string | null; funnelStageId?: string | null; lastMessageText?: string | null; lastMessageAt?: any; createdAt?: any;
};
type Etapa = { id: string; name: string; color?: string | null; isInitial?: boolean; order?: number };
type Msg = { id: string; phone: string; text: string; direction: string; created_at: string };

const parseMsgDate = (v: any): Date | null => {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v?.toDate === 'function') return v.toDate();
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
};
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR');
const digitos = (s?: string | null) => String(s || '').replace(/\D/g, '');
const nomeDoLead = (l: LeadLike) => (l.contactName || l.fullName || l.whatsappName || l.phone || 'Cliente').trim();

const fmtTel = (p?: string | null) => {
  const d = digitos(p).replace(/^55/, '');
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : (p || '');
};
const fmtQuando = (v: any) => {
  const d = parseMsgDate(v);
  if (!d) return '';
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const dia = new Date(d); dia.setHours(0, 0, 0, 0);
  const diff = Math.round((hoje.getTime() - dia.getTime()) / 86400000);
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return diff === 0 ? `Hoje ${hora}` : diff === 1 ? `Ontem ${hora}` : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hora}`;
};

// Destaca o termo (sem diferenciar acento/maiúscula) em amarelo.
const Destaque = ({ texto, termo }: { texto: string; termo: string }) => {
  const t = semAcento(termo.trim());
  if (!t) return <>{texto}</>;
  const base = semAcento(texto);
  const partes: React.ReactNode[] = [];
  let i = 0, k = 0;
  while (true) {
    const j = base.indexOf(t, i);
    if (j < 0) break;
    if (j > i) partes.push(texto.slice(i, j));
    partes.push(<mark key={k++} className="bg-amber-400/30 text-amber-100 rounded px-0.5">{texto.slice(j, j + t.length)}</mark>);
    i = j + t.length;
  }
  partes.push(texto.slice(i));
  return <>{partes}</>;
};

// Mostra o trecho da mensagem em volta do termo (mensagens longas).
const trecho = (texto: string, termo: string) => {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  if (t.length <= 160) return t;
  const j = semAcento(t).indexOf(semAcento(termo.trim()));
  if (j < 0) return t.slice(0, 157) + '…';
  const ini = Math.max(0, j - 60);
  return (ini > 0 ? '…' : '') + t.slice(ini, ini + 157) + (ini + 157 < t.length ? '…' : '');
};

export const ResultadoBuscaFunil = ({ termo, leads, etapas, onAbrir, compacto }: {
  termo: string; leads: LeadLike[]; etapas: Etapa[];
  onAbrir: (lead: LeadLike, messageId?: string) => void;
  compacto?: boolean; // conversa aberta ao lado: coluna estreita
}) => {
  const t = termo.trim();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [buscando, setBuscando] = useState(false);

  const etapaDe = (l: LeadLike) => etapas.find(e => e.id === l.funnelStageId) || etapas.find(e => e.isInitial || e.order === 0);
  const leadPorTelefone = useMemo(() => {
    const m = new Map<string, LeadLike>();
    for (const l of leads) { const d = digitos(l.phone); if (d) { m.set(d, l); m.set(d.replace(/^55/, ''), l); } }
    return m;
  }, [leads]);
  const leadDaMsg = (phone: string) => leadPorTelefone.get(digitos(phone)) || leadPorTelefone.get(digitos(phone).replace(/^55/, ''));

  // Mensagens com o termo (a partir de 2 letras; espera parar de digitar).
  useEffect(() => {
    if (t.length < 2) { setMsgs([]); return; }
    let vivo = true;
    setBuscando(true);
    const timer = setTimeout(async () => {
      const padrao = `%${t.replace(/[%_\\]/g, '\\$&')}%`;
      const { data } = await supabase.from('crm_messages').select('id, phone, text, direction, created_at')
        .eq('company_id', 'rafa-arts').ilike('text', padrao).or('is_note.is.null,is_note.eq.false')
        .neq('content_type', 'call').order('created_at', { ascending: false }).limit(80);
      if (!vivo) return;
      setMsgs(((data || []) as Msg[]).filter(m => m.text && leadDaMsg(m.phone)));
      setBuscando(false);
    }, 350);
    return () => { vivo = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, leadPorTelefone]);

  const contatos = useMemo(() => {
    if (!t) return [];
    const tt = semAcento(t), td = digitos(t);
    return leads.filter(l => {
      const nome = semAcento(`${l.fullName || ''} ${l.contactName || ''} ${l.whatsappName || ''}`);
      return nome.includes(tt) || (td.length >= 3 && digitos(l.phone).includes(td));
    });
  }, [leads, t]);

  const msgsPorLead = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of msgs) { const l = leadDaMsg(x.phone); if (l) m.set(l.id, (m.get(l.id) || 0) + 1); }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs]);

  const ChipEtapa = ({ l }: { l: LeadLike }) => {
    const e = etapaDe(l);
    if (!e) return null;
    const c = e.color || '#4cc9f0';
    return <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-md border shrink-0" style={{ color: c, borderColor: `${c}55`, background: `${c}1a` }}>{e.name}</span>;
  };

  return (
    <div className="grow min-h-0 h-full overflow-y-auto custom-scrollbar pb-4">
      <div className={cn('mx-auto space-y-3 px-1', !compacto && 'max-w-3xl')}>
        <p className="text-[11px] text-white/50 pt-1">
          Resultados para <b className="text-white">"{t}"</b> · {contatos.length} contato{contatos.length === 1 ? '' : 's'} · {buscando ? 'procurando mensagens…' : `${msgs.length} mensage${msgs.length === 1 ? 'm' : 'ns'}`}
        </p>

        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-white/50 mb-1.5 flex items-center gap-1.5"><Users size={12} /> Contatos ({contatos.length})</p>
          {!contatos.length && <p className="text-xs text-white/35 px-1">Nenhum contato com esse nome ou telefone.</p>}
          <div className="space-y-1.5">
            {contatos.map(l => {
              const n = msgsPorLead.get(l.id) || 0;
              return (
                <button key={l.id} type="button" onClick={() => onAbrir(l)}
                  className="w-full text-left p-2.5 rounded-xl border bg-slate-900/60 border-white/5 hover:border-white/15 hover:bg-slate-900/90 flex items-center gap-2.5 cursor-pointer transition-all">
                  <AvatarPhoto photoUrl={l.photoUrl} name={nomeDoLead(l)} className="w-10 h-10 rounded-full bg-slate-800 border border-white/15 shrink-0" textClassName="text-[11px] font-black text-white/80" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 min-w-0"><p className="font-bold text-white text-xs truncate"><Destaque texto={nomeDoLead(l)} termo={t} /></p><ChipEtapa l={l} /></div>
                    <p className="text-[11px] text-white/45 truncate">{fmtTel(l.phone)}{l.lastMessageText ? ` · ${l.lastMessageText}` : ''}</p>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className="text-[10px] text-white/40">{fmtQuando(l.lastMessageAt || l.createdAt)}</span>
                    {n > 0 && <span className="text-[9px] font-black text-amber-200 bg-amber-500/15 px-1.5 rounded whitespace-nowrap">{n} msg com "{t}"</span>}
                  </div>
                  <ChevronRight size={14} className="text-white/25 shrink-0" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="h-px bg-white/15" />

        <div>
          <p className="text-[10px] font-black uppercase tracking-widest text-white/50 mb-1.5 flex items-center gap-1.5">
            <MessageSquare size={12} /> Mensagens ({msgs.length}){buscando && <Loader2 size={11} className="animate-spin" />}
          </p>
          {t.length < 2 && <p className="text-xs text-white/35 px-1">Digite pelo menos 2 letras para procurar nas mensagens.</p>}
          {t.length >= 2 && !buscando && !msgs.length && <p className="text-xs text-white/35 px-1">Nenhuma mensagem com essa palavra.</p>}
          <div className="space-y-1.5">
            {msgs.map(m => {
              const l = leadDaMsg(m.phone)!;
              return (
                <button key={m.id} type="button" onClick={() => onAbrir(l, m.id)}
                  className="w-full text-left p-2.5 rounded-xl border bg-slate-900/60 border-white/5 hover:border-white/15 hover:bg-slate-900/90 flex items-start gap-2.5 cursor-pointer transition-all">
                  <AvatarPhoto photoUrl={l.photoUrl} name={nomeDoLead(l)} className="w-10 h-10 rounded-full bg-slate-800 border border-white/15 shrink-0" textClassName="text-[11px] font-black text-white/80" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <p className="font-bold text-white text-xs truncate">{nomeDoLead(l)}</p><ChipEtapa l={l} />
                      <span className="ml-auto text-[10px] text-white/40 shrink-0">{fmtQuando(m.created_at)}</span>
                    </div>
                    <p className="text-[12px] text-white/75 mt-0.5 leading-snug break-words">
                      <span className="text-white/40">{m.direction === 'outgoing' ? 'Você' : 'Cliente'}: </span><Destaque texto={trecho(m.text, t)} termo={t} />
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
