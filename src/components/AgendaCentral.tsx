// Agenda (Opções → Integrações): tudo o que está agendado num lugar só, em SEMANA ou MÊS.
//   📢 status agendados (api/_lib/status-agenda.js)  +  💬 mensagens agendadas de todas as conversas (crm_scheduled_messages)
// Tocar num horário vazio: agendar Status ou Mensagem para um contato naquele horário.
// Tocar num item: ver, remarcar, cancelar (mensagem: abrir a conversa).
// Quem envia é o servidor (relógio de 1 minuto): funciona com o CRM fechado.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, CalendarClock, Megaphone, MessageCircle, X, Loader2, Plus, Trash2 } from 'lucide-react';
import { supabase } from '../supabase';
import { cn } from './SharedUI';
import { showAlert, showConfirm } from '../lib/notify';
import {
  chamarAgendaStatus, EscolherHorario, MiniaturaStatus, PostarStatusModal, textoQuando,
  type StatusAgendado,
} from './StatusWhatsApp';
import { NovaConversaModal, type ContatoConversa } from './NovaConversaModal';

type Item =
  | { tipo: 'status'; id: string; quando: Date; estado: string; erro?: string | null; dado: StatusAgendado }
  | { tipo: 'msg'; id: string; quando: Date; estado: string; erro?: string | null; dado: any; nome: string; foto?: string | null };

const HORAS = Array.from({ length: 18 }, (_, k) => k + 6); // 6h às 23h
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const inicioDia = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const mesmoDia = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const inicioSemana = (d: Date) => { const x = inicioDia(d); x.setDate(x.getDate() - x.getDay()); return x; };
const somaDias = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const ESTADO_MSG: Record<string, string> = { scheduled: 'pendente', sending: 'postando', sent: 'postado', failed: 'falhou' };
const COR_ESTADO: Record<string, string> = {
  pendente: 'border-sky-400/50 bg-sky-500/10', postando: 'border-amber-400/50 bg-amber-500/10',
  postado: 'border-emerald-400/40 bg-emerald-500/10 opacity-70', falhou: 'border-rose-400/60 bg-rose-500/15',
};
const ROTULO_ESTADO: Record<string, string> = { pendente: 'Agendado', postando: 'Enviando…', postado: 'Enviado', falhou: 'Falhou' };

export const AgendaCentral: React.FC<{ userId?: string; userName?: string; onAbrirConversa?: (telefone: string, nome: string) => void }> = ({ userId, userName, onAbrirConversa }) => {
  const [vista, setVista] = useState<'semana' | 'mes'>('semana');
  const [dia, setDia] = useState<Date>(inicioDia(new Date()));
  const [itens, setItens] = useState<Item[] | null>(null);
  const [aberto, setAberto] = useState<Item | null>(null);
  const [novo, setNovo] = useState<Date | null>(null);            // escolher Status ou Mensagem
  const [novoStatus, setNovoStatus] = useState<Date | null>(null);
  const [novaMsg, setNovaMsg] = useState<{ quando: Date; contato?: { telefone: string; nome: string } } | null>(null);
  const [escolhendoContato, setEscolhendoContato] = useState(false);
  const [contatos, setContatos] = useState<ContatoConversa[]>([]);

  // Intervalo carregado: a semana ou o mês visível (com folga)
  const intervalo = useMemo(() => {
    if (vista === 'semana') { const a = inicioSemana(dia); return { de: a, ate: somaDias(a, 7) }; }
    const a = new Date(dia.getFullYear(), dia.getMonth(), 1); const de = inicioSemana(a);
    return { de, ate: somaDias(de, 42) };
  }, [vista, dia]);

  const carregar = useCallback(async () => {
    try {
      const [st, msgs] = await Promise.all([
        chamarAgendaStatus(userId, { acao: 'listar', desde: intervalo.de.toISOString(), ate: intervalo.ate.toISOString() }).then((j) => j.itens as StatusAgendado[]).catch(() => []),
        supabase.from('crm_scheduled_messages').select('*').eq('company_id', 'rafa-arts')
          .in('status', ['scheduled', 'sending', 'sent', 'failed'])
          .gte('scheduled_for', intervalo.de.toISOString()).lt('scheduled_for', intervalo.ate.toISOString())
          .order('scheduled_for', { ascending: true }).limit(500).then(({ data }) => data || []),
      ]);
      // Nome e foto dos contatos das mensagens
      const ids = [...new Set(msgs.map((m: any) => m.lead_id).filter(Boolean))];
      const leads = new Map<string, any>();
      if (ids.length) {
        const { data } = await supabase.from('leads').select('id, full_name, whatsapp_name, contact_name, phone, photo_url').in('id', ids);
        (data || []).forEach((l: any) => leads.set(l.id, l));
      }
      const lista: Item[] = [
        ...st.map((s): Item => ({ tipo: 'status', id: s.id, quando: new Date(s.quando), estado: s.estado, erro: s.erro, dado: s })),
        ...msgs.map((m: any): Item => {
          const l = leads.get(m.lead_id);
          return {
            tipo: 'msg', id: m.id, quando: new Date(m.scheduled_for), estado: ESTADO_MSG[m.status] || 'pendente', erro: m.error_message, dado: m,
            nome: l?.contact_name || l?.full_name || l?.whatsapp_name || `+${String(m.phone || '').replace(/\D/g, '')}`, foto: l?.photo_url || null,
          };
        }),
      ].sort((a, b) => a.quando.getTime() - b.quando.getTime());
      setItens(lista);
    } catch (e) {
      console.warn('[agenda] erro ao carregar', e);
      setItens([]);
    }
  }, [userId, intervalo]);

  useEffect(() => { setItens(null); carregar(); }, [carregar]);
  useEffect(() => {
    const canal = supabase.channel(`agenda-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'crm_scheduled_messages' }, () => carregar())
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, [carregar]);

  const doDia = (d: Date) => (itens || []).filter((x) => mesmoDia(x.quando, d));
  const navegar = (n: number) => setDia((d) => (vista === 'semana' ? somaDias(d, 7 * n) : new Date(d.getFullYear(), d.getMonth() + n, 1)));
  const titulo = vista === 'semana'
    ? (() => { const a = inicioSemana(dia), b = somaDias(a, 6); return `${a.getDate()}/${a.getMonth() + 1} a ${b.getDate()}/${b.getMonth() + 1}`; })()
    : dia.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  const tocarHorario = (h: number) => {
    const q = new Date(dia); q.setHours(h, 0, 0, 0);
    if (q.getTime() < Date.now() + 5 * 60000) { showAlert('Esse horário já passou. Escolha um horário mais à frente.'); return; }
    setNovo(q);
  };

  const abrirEscolherContato = async () => {
    setEscolhendoContato(true);
    if (contatos.length) return;
    const { data } = await supabase.from('leads').select('id, full_name, whatsapp_name, contact_name, phone, photo_url, last_message_text')
      .eq('company_id', 'rafa-arts').order('last_message_at', { ascending: false, nullsFirst: false }).limit(400);
    setContatos((data || []).filter((l: any) => l.phone).map((l: any) => ({
      chave: String(l.phone).replace(/\D/g, '').slice(-8), nome: l.contact_name || l.full_name || l.whatsapp_name || `+${l.phone}`,
      telefone: l.phone, foto: l.photo_url, ultimaMensagem: l.last_message_text,
    })));
  };

  return (
    <div className="space-y-4">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex bg-white/5 rounded-xl p-1">
          {(['semana', 'mes'] as const).map((v) => (
            <button key={v} type="button" onClick={() => setVista(v)} className={cn('h-8 px-3 rounded-lg text-xs font-bold cursor-pointer', vista === v ? 'bg-white/15 text-white' : 'text-white/50')}>{v === 'semana' ? 'Semana' : 'Mês'}</button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => navegar(-1)} className="w-8 h-8 rounded-lg bg-white/5 text-white flex items-center justify-center cursor-pointer" title="Anterior"><ChevronLeft size={16} /></button>
          <button type="button" onClick={() => setDia(inicioDia(new Date()))} className="h-8 px-3 rounded-lg bg-white/5 text-white text-xs font-bold cursor-pointer">Hoje</button>
          <button type="button" onClick={() => navegar(1)} className="w-8 h-8 rounded-lg bg-white/5 text-white flex items-center justify-center cursor-pointer" title="Próximo"><ChevronRight size={16} /></button>
        </div>
        <span className="text-sm font-bold text-white first-letter:uppercase">{titulo}</span>
        {itens === null && <Loader2 size={15} className="animate-spin text-white/50" />}
      </div>

      {/* Dias: faixa da semana ou grade do mês */}
      {vista === 'semana' ? (
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: 7 }, (_, k) => somaDias(inicioSemana(dia), k)).map((d) => {
            const lista = doDia(d); const sel = mesmoDia(d, dia); const hoje = mesmoDia(d, new Date());
            return (
              <button key={d.toISOString()} type="button" onClick={() => setDia(d)}
                className={cn('rounded-xl py-2 flex flex-col items-center gap-0.5 cursor-pointer border', sel ? 'bg-emerald-500/20 border-emerald-400/60' : 'bg-white/5 border-transparent hover:bg-white/10')}>
                <span className="text-[10px] uppercase text-white/50">{DIAS[d.getDay()]}</span>
                <span className={cn('text-sm font-black', hoje ? 'text-emerald-300' : 'text-white')}>{d.getDate()}</span>
                <span className="flex gap-0.5 h-1.5">
                  {lista.some((x) => x.tipo === 'status') && <span className="w-1.5 h-1.5 rounded-full bg-violet-400" />}
                  {lista.some((x) => x.tipo === 'msg') && <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-7 gap-1">
          {DIAS.map((d) => <div key={d} className="text-[10px] uppercase text-white/40 text-center">{d}</div>)}
          {Array.from({ length: 42 }, (_, k) => somaDias(intervalo.de, k)).map((d) => {
            const lista = doDia(d); const doMes = d.getMonth() === dia.getMonth(); const hoje = mesmoDia(d, new Date());
            return (
              <button key={d.toISOString()} type="button" onClick={() => { setDia(d); setVista('semana'); }}
                className={cn('min-h-[54px] rounded-lg p-1 flex flex-col items-start gap-0.5 cursor-pointer border text-left', doMes ? 'bg-white/5 border-white/5 hover:bg-white/10' : 'bg-transparent border-transparent opacity-40')}>
                <span className={cn('text-[11px] font-black', hoje ? 'text-emerald-300' : 'text-white')}>{d.getDate()}</span>
                {lista.filter((x) => x.tipo === 'status').length > 0 && <span className="text-[9px] font-bold text-violet-300">📢 {lista.filter((x) => x.tipo === 'status').length}</span>}
                {lista.filter((x) => x.tipo === 'msg').length > 0 && <span className="text-[9px] font-bold text-sky-300">💬 {lista.filter((x) => x.tipo === 'msg').length}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* Horários do dia escolhido */}
      {vista === 'semana' && (
        <div className="rounded-2xl border border-white/10 overflow-hidden">
          <div className="px-3 py-2 bg-white/5 text-xs font-bold text-white first-letter:uppercase">{dia.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}</div>
          {(() => {
            const lista = doDia(dia);
            const foraDaGrade = lista.filter((x) => x.quando.getHours() < HORAS[0]);
            return (
              <div className="divide-y divide-white/5">
                {foraDaGrade.length > 0 && <Linha hora="madrugada" itens={foraDaGrade} onItem={setAberto} />}
                {HORAS.map((h) => {
                  const daHora = lista.filter((x) => x.quando.getHours() === h);
                  return <Linha key={h} hora={`${String(h).padStart(2, '0')}:00`} itens={daHora} onItem={setAberto} onVazio={() => tocarHorario(h)} />;
                })}
              </div>
            );
          })()}
        </div>
      )}
      <p className="text-[11px] text-white/45 flex items-center gap-3 flex-wrap">
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-violet-400" /> Status</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-400" /> Mensagem para contato</span>
        Toque num horário para agendar. Sai sozinho, mesmo com o CRM fechado.
      </p>

      {/* Escolher: Status ou Mensagem */}
      {novo && createPortal(
        <Folha titulo={`Agendar para ${textoQuando(novo)}`} onFechar={() => setNovo(null)}>
          <button type="button" onClick={() => { setNovoStatus(novo); setNovo(null); }} className="w-full flex items-center gap-3 p-3 rounded-xl bg-white/5 hover:bg-white/10 cursor-pointer text-left">
            <span className="w-10 h-10 rounded-full bg-violet-500/25 text-violet-300 flex items-center justify-center"><Megaphone size={18} /></span>
            <span><span className="block font-bold text-white">Status</span><span className="text-xs text-white/55">Texto, foto ou vídeo para todos os contatos</span></span>
          </button>
          <button type="button" onClick={() => { setNovaMsg({ quando: novo }); setNovo(null); abrirEscolherContato(); }} className="w-full flex items-center gap-3 p-3 rounded-xl bg-white/5 hover:bg-white/10 cursor-pointer text-left">
            <span className="w-10 h-10 rounded-full bg-sky-500/25 text-sky-300 flex items-center justify-center"><MessageCircle size={18} /></span>
            <span><span className="block font-bold text-white">Mensagem para um contato</span><span className="text-xs text-white/55">Escolha o contato e escreva</span></span>
          </button>
        </Folha>, document.body)}

      {novoStatus && (
        <PostarStatusModal userId={userId} quandoInicial={novoStatus} onFechar={() => setNovoStatus(null)} onPostado={() => { setNovoStatus(null); carregar(); }} />
      )}

      {escolhendoContato && novaMsg && (
        <NovaConversaModal
          leads={contatos}
          companyId="rafa-arts"
          onFechar={() => { setEscolhendoContato(false); if (!novaMsg.contato) setNovaMsg(null); }}
          onEscolher={(telefone, nome) => { setNovaMsg((m) => (m ? { ...m, contato: { telefone, nome } } : m)); setEscolhendoContato(false); }}
        />
      )}
      {novaMsg?.contato && !escolhendoContato && (
        <NovaMensagemAgendada
          contato={novaMsg.contato}
          quandoInicial={novaMsg.quando}
          autor={userName}
          onFechar={() => setNovaMsg(null)}
          onSalvo={() => { setNovaMsg(null); carregar(); }}
        />
      )}

      {aberto && (
        <DetalheItem item={aberto} userId={userId} onFechar={() => setAberto(null)} onMudou={() => { setAberto(null); carregar(); }}
          onAbrirConversa={onAbrirConversa} />
      )}
    </div>
  );
};

const Linha: React.FC<{ hora: string; itens: Item[]; onItem: (i: Item) => void; onVazio?: () => void }> = ({ hora, itens, onItem, onVazio }) => (
  <div className="flex items-stretch min-h-[44px]">
    <div className="w-14 shrink-0 text-[11px] text-white/45 pt-2.5 pl-3">{hora}</div>
    <div className="flex-1 min-w-0 py-1.5 pr-2 flex flex-col gap-1">
      {itens.map((it) => (
        <button key={`${it.tipo}-${it.id}`} type="button" onClick={() => onItem(it)}
          className={cn('w-full flex items-center gap-2 px-2 py-1.5 rounded-lg border text-left cursor-pointer', COR_ESTADO[it.estado] || COR_ESTADO.pendente)}>
          {it.tipo === 'status'
            ? <MiniaturaStatus st={it.dado.st} className="w-7 h-8 shrink-0" />
            : it.foto ? <img src={it.foto} alt="" className="w-7 h-7 rounded-full object-cover shrink-0" referrerPolicy="no-referrer" />
              : <span className="w-7 h-7 rounded-full bg-sky-500/30 text-sky-200 flex items-center justify-center text-[11px] font-black shrink-0">{it.nome.replace('+', '').charAt(0).toUpperCase()}</span>}
          <span className="min-w-0 flex-1">
            <span className="block text-[12px] font-bold text-white truncate">
              {String(it.quando.getHours()).padStart(2, '0')}:{String(it.quando.getMinutes()).padStart(2, '0')} · {it.tipo === 'status' ? '📢 Status' : `💬 ${it.nome}`}
            </span>
            <span className="block text-[11px] text-white/55 truncate">{it.tipo === 'status' ? (it.dado.st.texto || (it.dado.st.tipo === 'video' ? 'Vídeo' : 'Foto')) : (it.dado.text || (it.dado.media_type ? 'Imagem' : ''))}</span>
          </span>
          <span className="text-[9px] font-bold text-white/70 shrink-0">{ROTULO_ESTADO[it.estado]}</span>
        </button>
      ))}
      {onVazio && (
        <button type="button" onClick={onVazio} className={cn('w-full rounded-lg text-left text-[11px] text-white/25 hover:text-white/70 hover:bg-white/5 cursor-pointer flex items-center gap-1 px-2', itens.length ? 'h-6' : 'h-8')} title="Agendar neste horário">
          <Plus size={12} /> {itens.length ? '' : 'Agendar'}
        </button>
      )}
    </div>
  </div>
);

const Folha: React.FC<{ titulo: string; onFechar: () => void; children: React.ReactNode }> = ({ titulo, onFechar, children }) => (
  <div className="fixed inset-0 z-[400] bg-black/75 flex items-end sm:items-center justify-center tela-visivel area-segura-modal" onClick={onFechar}>
    <div className="tema-proprio w-full sm:w-[420px] bg-[#111] border border-white/10 rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-white font-extrabold text-base first-letter:uppercase">{titulo}</h3>
        <button type="button" onClick={onFechar} className="w-9 h-9 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer shrink-0" title="Fechar"><X size={18} /></button>
      </div>
      {children}
    </div>
  </div>
);

/** Mensagem agendada nova (texto) para um contato. Vai para crm_scheduled_messages (o mesmo das conversas). */
const NovaMensagemAgendada: React.FC<{ contato: { telefone: string; nome: string }; quandoInicial: Date; autor?: string; onFechar: () => void; onSalvo: () => void }> = ({ contato, quandoInicial, autor, onFechar, onSalvo }) => {
  const [texto, setTexto] = useState('');
  const [quando, setQuando] = useState<Date | null>(quandoInicial);
  const [salvando, setSalvando] = useState(false);
  const salvar = async () => {
    if (!texto.trim()) { showAlert('Escreva a mensagem.'); return; }
    if (!quando || quando.getTime() < Date.now() + 60000) { showAlert('Escolha um horário no futuro.'); return; }
    setSalvando(true);
    try {
      const dig = contato.telefone.replace(/\D/g, '');
      const { data: lead } = await supabase.from('leads').select('id').eq('company_id', 'rafa-arts').ilike('phone', `%${dig.slice(-8)}%`).limit(1).maybeSingle();
      const { error } = await supabase.from('crm_scheduled_messages').insert({
        company_id: 'rafa-arts', lead_id: (lead as any)?.id || null, phone: contato.telefone, status: 'scheduled',
        created_by: autor || null, text: texto.trim(), scheduled_for: quando.toISOString(),
      });
      if (error) throw error;
      showAlert(`Mensagem para ${contato.nome || contato.telefone} agendada para ${textoQuando(quando)}.`);
      onSalvo();
    } catch (e: any) {
      showAlert(`Não foi possível agendar: ${e?.message || 'erro'}`);
    } finally { setSalvando(false); }
  };
  return createPortal(
    <Folha titulo={`Mensagem para ${contato.nome || contato.telefone}`} onFechar={onFechar}>
      <textarea value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escreva a mensagem" rows={5}
        className="rounded-xl bg-white/5 border border-white/10 p-3 text-white placeholder:text-white/40 outline-none focus:border-emerald-500 resize-none" />
      <EscolherHorario valor={quando} onMudar={setQuando} />
      <button type="button" disabled={salvando} onClick={salvar} className="h-12 rounded-xl bg-emerald-500 text-black font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60">
        {salvando ? <Loader2 size={18} className="animate-spin" /> : <CalendarClock size={18} />} {quando ? `Agendar para ${textoQuando(quando)}` : 'Agendar'}
      </button>
    </Folha>, document.body);
};

/** Detalhe de um item: remarcar, cancelar, abrir conversa. */
const DetalheItem: React.FC<{ item: Item; userId?: string; onFechar: () => void; onMudou: () => void; onAbrirConversa?: (t: string, n: string) => void }> = ({ item, userId, onFechar, onMudou, onAbrirConversa }) => {
  const [novoQuando, setNovoQuando] = useState<Date | null>(item.quando);
  const [remarcar, setRemarcar] = useState(false);
  const editavel = item.estado === 'pendente' || item.estado === 'falhou';
  const salvarHorario = async () => {
    if (!novoQuando) return;
    try {
      if (item.tipo === 'status') await chamarAgendaStatus(userId, { acao: 'alterar', id: item.id, quando: novoQuando.toISOString() });
      else {
        const { error } = await supabase.from('crm_scheduled_messages').update({ scheduled_for: novoQuando.toISOString(), status: 'scheduled', error_message: null, updated_at: new Date().toISOString() }).eq('id', item.id);
        if (error) throw error;
      }
      onMudou();
    } catch (e: any) { showAlert(e?.message || 'Não foi possível remarcar.'); }
  };
  const cancelar = async () => {
    if (!(await showConfirm(item.tipo === 'status' ? 'Cancelar este status agendado?' : 'Cancelar esta mensagem agendada?'))) return;
    try {
      if (item.tipo === 'status') await chamarAgendaStatus(userId, { acao: 'cancelar', id: item.id });
      else {
        const { error } = await supabase.from('crm_scheduled_messages').update({ status: 'canceled', updated_at: new Date().toISOString() }).eq('id', item.id);
        if (error) throw error;
      }
      onMudou();
    } catch (e: any) { showAlert(e?.message || 'Não foi possível cancelar.'); }
  };
  return createPortal(
    <Folha titulo={item.tipo === 'status' ? `Status · ${textoQuando(item.quando)}` : `${item.nome} · ${textoQuando(item.quando)}`} onFechar={onFechar}>
      {item.tipo === 'status' ? (
        <div className="flex gap-3 items-start">
          <MiniaturaStatus st={item.dado.st} className="w-24 h-32 shrink-0 text-[11px]" />
          <p className="text-sm text-white/80 whitespace-pre-wrap break-words">{item.dado.st.texto || (item.dado.st.tipo === 'video' ? 'Vídeo' : 'Foto')}</p>
        </div>
      ) : (
        <div className="rounded-xl bg-emerald-900/40 p-3 text-sm text-white whitespace-pre-wrap break-words">
          {item.dado.media_url && <img src={item.dado.media_url} alt="" className="max-h-48 rounded-lg mb-2" />}
          {item.dado.text}
        </div>
      )}
      <div className="text-xs text-white/60">
        {ROTULO_ESTADO[item.estado]}{item.erro ? ` · ${item.erro}` : ''}
        {item.tipo === 'status' && item.estado === 'postado' && item.dado.total ? ` · para ${item.dado.total} contatos` : ''}
      </div>
      {remarcar ? (
        <>
          <EscolherHorario valor={novoQuando} onMudar={setNovoQuando} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRemarcar(false)} className="h-10 px-4 rounded-full text-white/70 font-bold text-sm cursor-pointer">Voltar</button>
            <button type="button" disabled={!novoQuando} onClick={salvarHorario} className="h-10 px-4 rounded-full bg-emerald-500 text-black font-bold text-sm cursor-pointer disabled:opacity-50">Salvar horário</button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          {item.tipo === 'msg' && onAbrirConversa && (
            <button type="button" onClick={() => { onFechar(); onAbrirConversa(item.dado.phone, item.nome.startsWith('+') ? '' : item.nome); }} className="h-10 px-4 rounded-full bg-white/10 text-white font-bold text-sm flex items-center gap-1.5 cursor-pointer"><MessageCircle size={15} /> Conversa</button>
          )}
          {editavel && <button type="button" onClick={() => setRemarcar(true)} className="h-10 px-4 rounded-full bg-white/10 text-white font-bold text-sm cursor-pointer">{item.estado === 'falhou' ? 'Tentar de novo' : 'Remarcar'}</button>}
          {editavel && <button type="button" onClick={cancelar} className="h-10 px-4 rounded-full bg-rose-600 text-white font-bold text-sm flex items-center gap-1.5 cursor-pointer"><Trash2 size={15} /> Cancelar</button>}
        </div>
      )}
    </Folha>, document.body);
};
