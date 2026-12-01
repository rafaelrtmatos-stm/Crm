// Regras da etapa (como os gatilhos de etapa do Kommo): "quando o lead for movido para / criado nesta etapa,
// faça X". Fica em funnel_stages.automations.regras; quem executa é o servidor (api/_lib/regras-etapa.js).
import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Zap, ChevronUp, ChevronDown } from 'lucide-react';
import { supabase } from '../../supabase';
import { Modal, Button, cn } from '../SharedUI';
import { Toggle, inputCls, labelCls } from '../robozinho/ui';
import { showAlert, showConfirm } from '../../lib/notify';
import { Bot, listarBots } from '../../lib/bots';
import { CampoComVariaveis } from '../bots/CampoComVariaveis';
import { SeletorMensagemRapida } from '../bots/SeletorMensagemRapida';
import { ACOES_REGRA, AcaoRegra, QuandoRegra, RegraEtapa, acaoPadrao, novaRegra, resumoRegra } from '../../lib/regrasEtapa';

type Etapa = { id: string; name: string; automations?: any };

export const RegrasEtapaModal = ({ etapa, onFechar, onSalvo }: { etapa: Etapa | null; onFechar: () => void; onSalvo?: (regras: RegraEtapa[]) => void }) => {
  const [regras, setRegras] = useState<RegraEtapa[]>([]);
  const [aberta, setAberta] = useState<string | null>(null);
  const [bots, setBots] = useState<Bot[]>([]);
  const [usuarios, setUsuarios] = useState<{ id: string; name: string }[]>([]);
  const [salvando, setSalvando] = useState(false);
  const [alterado, setAlterado] = useState(false);

  useEffect(() => {
    if (!etapa) return;
    const atuais: RegraEtapa[] = Array.isArray(etapa.automations?.regras) ? etapa.automations.regras : [];
    setRegras(atuais);
    setAberta(atuais.length ? null : null);
    setAlterado(false);
    listarBots().then(setBots).catch(() => setBots([]));
    supabase.from('usuarios').select('id, name').order('name', { ascending: true })
      .then(({ data }) => setUsuarios(((data || []) as any[]).filter(u => u.name)));
  }, [etapa?.id]);

  const mudar = (id: string, f: (r: RegraEtapa) => RegraEtapa) => { setRegras(rs => rs.map(r => r.id === id ? f(r) : r)); setAlterado(true); };
  const mudarAcao = (id: string, patch: Partial<AcaoRegra> | AcaoRegra) => mudar(id, r => ({ ...r, acao: { ...r.acao, ...patch } as AcaoRegra }));
  const mover = (i: number, d: number) => { setRegras(rs => { const n = [...rs]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n; }); setAlterado(true); };

  const adicionar = () => { const r = novaRegra(); setRegras(rs => [...rs, r]); setAberta(r.id); setAlterado(true); };

  const salvar = async () => {
    if (!etapa) return;
    const incompleta = regras.find(r => {
      const a: any = r.acao;
      if (!r.quando.length) return true;
      if (a.tipo === 'iniciar_bot') return !a.botId;
      if (a.tipo === 'criar_tarefa') return !String(a.titulo || '').trim();
      if (a.tipo === 'tag_add' || a.tipo === 'tag_remove') return !String(a.valor || '').trim();
      if (a.tipo === 'responsavel') return !a.userId;
      if (a.tipo === 'mensagem') return !String(a.texto || '').trim() && !a.rapida?.id;
      return false;
    });
    if (incompleta) { setAberta(incompleta.id); showAlert('Complete a regra marcada antes de salvar.'); return; }
    setSalvando(true);
    try {
      const { data: atual } = await supabase.from('funnel_stages').select('automations').eq('id', etapa.id).maybeSingle();
      const automations = { ...((atual as any)?.automations || {}), regras };
      const { error } = await supabase.from('funnel_stages').update({ automations, updated_at: new Date().toISOString() }).eq('id', etapa.id);
      if (error) throw error;
      setAlterado(false);
      onSalvo?.(regras);
      onFechar();
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível salvar as regras da etapa.');
    } finally { setSalvando(false); }
  };

  const fechar = async () => {
    if (alterado && !(await showConfirm('Sair sem salvar as regras?'))) return;
    onFechar();
  };

  return (
    <Modal isOpen={!!etapa} onClose={fechar} title={`Regras da etapa: ${etapa?.name || ''}`} size="md" zIndex={120}>
      <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1" style={{ width: 'min(600px, 92vw)' }}>
        <p className="text-[11px] text-white/50 leading-relaxed">
          Como no Kommo: quando um lead <b className="text-white/70">for movido para</b> ou <b className="text-white/70">criado nesta etapa</b>, o CRM faz as ações abaixo, na ordem.
          Só vale para leads que entrarem na etapa depois de salvar.
        </p>

        {!regras.length && <p className="text-sm text-white/40 text-center py-6">Nenhuma regra nesta etapa.</p>}

        {regras.map((r, i) => {
          const a: any = r.acao;
          const aberto = aberta === r.id;
          return (
            <div key={r.id} className={cn('rounded-2xl border bg-white/5', aberto ? 'border-white/30' : 'border-white/10', !r.ativa && 'opacity-60')}>
              <div className="flex items-center gap-2 px-3 py-2.5">
                <Zap size={14} className={r.ativa ? 'text-amber-300 shrink-0' : 'text-white/30 shrink-0'} />
                <button type="button" onClick={() => setAberta(aberto ? null : r.id)} className="flex-1 text-left text-xs font-bold text-white truncate">{resumoRegra(r)}</button>
                <div className="flex flex-col text-white/40">
                  <button type="button" disabled={i === 0} onClick={() => mover(i, -1)} className="hover:text-white disabled:opacity-20" title="Subir"><ChevronUp size={12} /></button>
                  <button type="button" disabled={i === regras.length - 1} onClick={() => mover(i, 1)} className="hover:text-white disabled:opacity-20" title="Descer"><ChevronDown size={12} /></button>
                </div>
                <Toggle ligado={r.ativa} onChange={v => mudar(r.id, x => ({ ...x, ativa: v }))} />
                <button type="button" onClick={() => { setRegras(rs => rs.filter(x => x.id !== r.id)); setAlterado(true); }} className="text-white/40 hover:text-rose-400 p-1" title="Apagar regra"><Trash2 size={14} /></button>
              </div>

              {aberto && (
                <div className="px-3 pb-3 space-y-3 border-t border-white/10 pt-3">
                  <div>
                    <label className={labelCls}>Quando</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {([['mover', 'Movido para esta etapa'], ['criar', 'Criado nesta etapa']] as [QuandoRegra, string][]).map(([q, t]) => {
                        const on = r.quando.includes(q);
                        return (
                          <button key={q} type="button" onClick={() => mudar(r.id, x => ({ ...x, quando: on ? x.quando.filter(y => y !== q) : [...x.quando, q] }))}
                            className={cn('h-9 px-2 rounded-xl border text-[11px] font-bold', on ? 'bg-white/10 border-white/40 text-white' : 'bg-white/5 border-white/10 text-white/50')}>{on ? '✓ ' : ''}{t}</button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Ação</label>
                    <select value={a.tipo} onChange={e => mudar(r.id, x => ({ ...x, acao: acaoPadrao(e.target.value as AcaoRegra['tipo']) }))} className={cn(inputCls, 'bg-slate-900')}>
                      {ACOES_REGRA.map(o => <option key={o.tipo} value={o.tipo}>{o.nome}</option>)}
                    </select>
                    <p className="text-[11px] text-white/40 mt-1">{ACOES_REGRA.find(o => o.tipo === a.tipo)?.dica}</p>
                  </div>

                  {a.tipo === 'iniciar_bot' && (
                    <select value={a.botId} onChange={e => mudarAcao(r.id, { botId: e.target.value, botNome: bots.find(b => b.id === e.target.value)?.nome || '' } as any)} className={cn(inputCls, 'bg-slate-900')}>
                      <option value="">Escolha o bot</option>
                      {bots.map(b => <option key={b.id} value={b.id}>{b.nome}{b.ativo ? '' : ' (desligado)'}</option>)}
                    </select>
                  )}
                  {a.tipo === 'criar_tarefa' && (
                    <div className="grid grid-cols-[1fr_130px] gap-2">
                      <input value={a.titulo} onChange={e => mudarAcao(r.id, { titulo: e.target.value } as any)} className={inputCls} placeholder="Título da tarefa" />
                      <select value={String(a.prazoHoras || 0)} onChange={e => mudarAcao(r.id, { prazoHoras: Number(e.target.value) } as any)} className={cn(inputCls, 'bg-slate-900')}>
                        <option value="0">Sem prazo</option><option value="1">Em 1 hora</option><option value="4">Em 4 horas</option>
                        <option value="24">Em 1 dia</option><option value="48">Em 2 dias</option><option value="72">Em 3 dias</option><option value="168">Em 7 dias</option>
                      </select>
                    </div>
                  )}
                  {(a.tipo === 'tag_add' || a.tipo === 'tag_remove') && (
                    <input value={a.valor} onChange={e => mudarAcao(r.id, { valor: e.target.value } as any)} className={inputCls} placeholder="ORCAMENTO, VIP" />
                  )}
                  {a.tipo === 'responsavel' && (
                    <select value={a.userId} onChange={e => mudarAcao(r.id, { userId: e.target.value, userNome: usuarios.find(u => u.id === e.target.value)?.name || '' } as any)} className={cn(inputCls, 'bg-slate-900')}>
                      <option value="">Escolha o usuário</option>
                      {usuarios.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  )}
                  {a.tipo === 'mensagem' && (
                    <div className="space-y-2">
                      <SeletorMensagemRapida valor={a.rapida} onChange={rapida => mudarAcao(r.id, { rapida } as any)} />
                      <label className={labelCls}>{a.rapida ? 'Texto extra (opcional)' : 'Texto'}</label>
                      <CampoComVariaveis value={a.texto || ''} onChange={texto => mudarAcao(r.id, { texto } as any)} rows={4} placeholder="Olá {nome}! ..." />
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        <div className="flex items-center gap-2 pt-1">
          <Button variant="secondary" icon={Plus} onClick={adicionar}>Adicionar regra</Button>
          <div className="ml-auto flex gap-2">
            <button type="button" onClick={fechar} className="h-9 px-3 rounded-xl text-xs font-bold text-white/60 hover:text-white hover:bg-white/5 border border-white/10">Cancelar</button>
            <Button onClick={salvar} disabled={salvando}>{salvando ? 'Salvando...' : 'Salvar'}</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
