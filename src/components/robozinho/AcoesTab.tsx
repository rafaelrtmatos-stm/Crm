// Aba "O que a IA pode fazer" — ações do agente. Tudo nasce desligado e só age quando a
// resposta automática estiver ligada e a conversa estiver no modo "Agente de IA".
import React, { useEffect, useState } from 'react';
import { ListChecks, CalendarClock, Package, Wallet, Plus, Trash2, X, CalendarPlus, Check } from 'lucide-react';
import { GlassCard, Button, Badge, Modal, cn } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import { Toggle, TituloSecao, CampoTexto, inputCls, labelCls } from './ui';
import { useAgente } from './useAgente';
import { TipoAgendamento, ItemConhecimento, listarConhecimento, salvarConhecimento, excluirConhecimento, assinarConhecimento } from '../../lib/robozinhoAgente';
import { criarEventoAgenda } from '../../lib/googleCalendar';

const CardAcao = ({ icon: Icon, titulo, descricao, ligado, onChange, children }: { icon: any; titulo: string; descricao: string; ligado: boolean; onChange: (v: boolean) => void; children?: React.ReactNode }) => (
  <GlassCard className={cn('p-5 space-y-4 border', ligado ? 'border-primary-500/40' : 'border-white/10')}>
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-primary-500/15 border border-primary-500/30 text-primary-400 flex items-center justify-center shrink-0"><Icon size={17} /></div>
        <div>
          <p className="text-sm font-bold text-white flex items-center gap-2">{titulo} <Badge variant={ligado ? 'success' : 'outline'} className="text-[9px]">{ligado ? 'Ligado' : 'Desligado'}</Badge></p>
          <p className="text-[11px] text-white/50 mt-0.5">{descricao}</p>
        </div>
      </div>
      <Toggle ligado={ligado} onChange={onChange} />
    </div>
    {children}
  </GlassCard>
);

const ListaChips = ({ itens, onChange, placeholder }: { itens: string[]; onChange: (v: string[]) => void; placeholder: string }) => {
  const [novo, setNovo] = useState('');
  const adicionar = () => {
    const v = novo.trim();
    if (!v || itens.includes(v)) return;
    onChange([...itens, v]);
    setNovo('');
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {itens.map(i => (
          <span key={i} className="text-[11px] bg-white/5 border border-white/10 rounded-full pl-2.5 pr-1 py-0.5 text-white/80 flex items-center gap-1">
            {i}<button onClick={() => onChange(itens.filter(x => x !== i))} className="p-0.5 hover:text-rose-400" aria-label={`Remover ${i}`}><X size={11} /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <input value={novo} onChange={e => setNovo(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') adicionar(); }} placeholder={placeholder} className={cn(inputCls, 'flex-1')} />
        <Button variant="secondary" icon={Plus} onClick={adicionar}>Adicionar</Button>
      </div>
    </div>
  );
};

const fmtData = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d.getTime()) ? d.toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'Data a combinar';
};

const PedidosDeAgendamento = ({ tipos }: { tipos: TipoAgendamento[] }) => {
  const [itens, setItens] = useState<ItemConhecimento[]>([]);
  const [enviandoId, setEnviandoId] = useState<string | null>(null);
  useEffect(() => {
    const carregar = () => listarConhecimento(['agendamento']).then(setItens).catch(err => console.error('[robozinho] erro ao carregar agendamentos:', err));
    carregar();
    return assinarConhecimento(carregar);
  }, []);
  if (itens.length === 0) return <p className="text-[11px] text-white/40">Nenhum agendamento feito pela IA ainda.</p>;

  const mudarStatus = (i: ItemConhecimento, campos: Record<string, any>) =>
    salvarConhecimento({ id: i.id, tipo: 'agendamento', titulo: i.titulo, conteudo: i.conteudo, campos: { ...i.campos, ...campos } });

  const paraAgenda = async (i: ItemConhecimento) => {
    if (!i.campos?.inicio) { showAlert('Esse agendamento ainda não tem data e hora definidas.'); return; }
    setEnviandoId(i.id);
    try {
      const tipo = tipos.find(t => t.nome === i.campos?.tipo);
      const idEvento = await criarEventoAgenda({
        titulo: `${i.campos?.tipo || 'Atendimento'} — ${i.campos?.nome || i.titulo}`,
        descricao: `Agendado pelo Robozinho Rafa.\nCliente: ${i.campos?.nome || ''}\nTelefone: ${i.campos?.telefone || i.titulo}\n${i.conteudo || ''}`,
        inicio: new Date(i.campos.inicio),
        duracaoMin: Number(tipo?.duracaoMin || i.campos?.duracaoMin || 60),
      });
      await mudarStatus(i, { googleEventId: idEvento, status: 'confirmado' });
      showAlert('Evento criado na sua Google Agenda.');
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível criar o evento.');
    } finally {
      setEnviandoId(null);
    }
  };

  return (
    <div className="space-y-2">
      {itens.map(i => (
        <div key={i.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-white/5 border border-white/10">
          <div className="min-w-0">
            <p className="text-xs font-bold text-white">{i.campos?.nome || 'Cliente'} · {i.campos?.tipo || 'Agendamento'}</p>
            <p className="text-[10px] text-white/50">{fmtData(i.campos?.inicio)} · {i.campos?.telefone || i.titulo}{i.conteudo ? ` · ${i.conteudo}` : ''}</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {i.campos?.googleEventId
              ? <Badge variant="success" className="text-[9px]">Na Google Agenda</Badge>
              : <Button size="sm" variant="secondary" icon={CalendarPlus} disabled={enviandoId === i.id} onClick={() => paraAgenda(i)}>Google Agenda</Button>}
            {i.campos?.status !== 'concluido' && (
              <button onClick={() => mudarStatus(i, { status: 'concluido' })} className="p-1.5 text-white/40 hover:text-emerald-400" title="Marcar como concluído"><Check size={14} /></button>
            )}
            <button onClick={async () => { if (await showConfirm('Excluir este agendamento?')) excluirConhecimento(i.id); }} className="p-1.5 text-white/40 hover:text-rose-400" title="Excluir"><Trash2 size={13} /></button>
          </div>
        </div>
      ))}
    </div>
  );
};

export const AcoesTab = () => {
  const { agente, atualizar } = useAgente();
  const { acoes } = agente;
  const [tipoForm, setTipoForm] = useState<TipoAgendamento | null>(null);

  const setAcao = <K extends keyof typeof acoes>(k: K, v: Partial<typeof acoes[K]>) =>
    atualizar(a => ({ ...a, acoes: { ...a.acoes, [k]: { ...a.acoes[k], ...v } } }));

  const salvarTipo = () => {
    if (!tipoForm || !tipoForm.nome.trim()) { showAlert('Dê um nome ao tipo de agendamento.'); return; }
    const t = { ...tipoForm, nome: tipoForm.nome.trim(), duracaoMin: Math.max(5, Number(tipoForm.duracaoMin) || 60) };
    const tipos = acoes.agendamentos.tipos.some(x => x.id === t.id)
      ? acoes.agendamentos.tipos.map(x => x.id === t.id ? t : x)
      : [...acoes.agendamentos.tipos, t];
    setAcao('agendamentos', { tipos });
    setTipoForm(null);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <GlassCard className="p-4 border border-amber-500/30 bg-amber-500/5 text-xs text-amber-200/80">
        Estas ações só são usadas pela <strong>resposta automática</strong>, nas conversas em modo <strong>Agente de IA</strong>. As sugestões do chat continuam funcionando normalmente, com tudo isso desligado.
      </GlassCard>

      <TituloSecao icon={ListChecks} titulo="O que sua IA pode fazer" />

      <CardAcao icon={ListChecks} titulo="Pedir informações do cliente" descricao="A IA pergunta os dados que faltam e guarda na conversa, para a equipe já receber tudo pronto."
        ligado={acoes.pedirInformacoes.ativo} onChange={v => setAcao('pedirInformacoes', { ativo: v })}>
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Quando pedir</label>
            <CampoTexto valor={acoes.pedirInformacoes.quando} onSalvar={v => setAcao('pedirInformacoes', { quando: v })} />
          </div>
          <div>
            <label className={labelCls}>Informações que a IA pede</label>
            <ListaChips itens={acoes.pedirInformacoes.campos} onChange={campos => setAcao('pedirInformacoes', { campos })} placeholder="Ex: Prazo desejado" />
          </div>
        </div>
      </CardAcao>

      <CardAcao icon={CalendarClock} titulo="Fazer agendamentos para clientes" descricao="A IA combina dia e horário (dentro do horário de atendimento) e registra o pedido aqui. Você confirma e manda para a Google Agenda com um clique."
        ligado={acoes.agendamentos.ativo} onChange={v => setAcao('agendamentos', { ativo: v })}>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className={labelCls}>Tipos de agendamento</p>
            <Button size="sm" variant="secondary" icon={Plus} onClick={() => setTipoForm({ id: `tipo-${Date.now()}`, nome: '', duracaoMin: 60, presencial: true, pedir: ['Nome', 'Telefone'] })}>Adicionar tipo</Button>
          </div>
          {acoes.agendamentos.tipos.length === 0 ? (
            <p className="text-[11px] text-white/40">Nenhum tipo ainda (ex: "Medição de fachada", "Aplicação de envelopamento").</p>
          ) : acoes.agendamentos.tipos.map(t => (
            <div key={t.id} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-white/5 border border-white/10">
              <button onClick={() => setTipoForm(t)} className="text-left min-w-0">
                <p className="text-xs font-bold text-white">{t.nome}</p>
                <p className="text-[10px] text-white/50">{t.duracaoMin} min, {t.presencial ? 'Presencial' : 'Online'}{t.pedir.length ? `, pedindo ${t.pedir.join(', ')}` : ''}</p>
              </button>
              <button onClick={() => setAcao('agendamentos', { tipos: acoes.agendamentos.tipos.filter(x => x.id !== t.id) })} className="p-1.5 text-white/40 hover:text-rose-400" title="Excluir"><Trash2 size={13} /></button>
            </div>
          ))}
          <div className="pt-3 border-t border-white/10 space-y-2">
            <p className={labelCls}>Agendamentos feitos pela IA</p>
            <PedidosDeAgendamento tipos={acoes.agendamentos.tipos} />
          </div>
        </div>
      </CardAcao>

      <CardAcao icon={Package} titulo="Consultar estoque e pedidos" descricao="A IA usa os produtos, preços e estoque do PDV para dizer se tem o item e quanto custa (respeitando a opção de compartilhar preços)."
        ligado={acoes.pedidosEstoque.ativo} onChange={v => setAcao('pedidosEstoque', { ativo: v })} />

      <CardAcao icon={Wallet} titulo="Enviar solicitação de pagamento" descricao="Quando o cliente pedir para pagar, a IA envia o link de pagamento PIX que já estiver aberto para o número dele. Ela nunca cria cobrança nem inventa valor; se não houver link, avisa a equipe."
        ligado={acoes.pagamento.ativo} onChange={v => setAcao('pagamento', { ativo: v })} />

      {tipoForm && (
        <Modal isOpen onClose={() => setTipoForm(null)} title="Tipo de agendamento">
          <div className="space-y-4 pt-2">
            <div>
              <label className={labelCls}>Nome *</label>
              <input value={tipoForm.nome} onChange={e => setTipoForm({ ...tipoForm, nome: e.target.value })} placeholder="Medição de fachada" className={inputCls} autoFocus />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Duração (minutos)</label>
                <input type="number" min={5} step={5} value={tipoForm.duracaoMin} onChange={e => setTipoForm({ ...tipoForm, duracaoMin: Number(e.target.value) })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Formato</label>
                <select value={tipoForm.presencial ? 'p' : 'o'} onChange={e => setTipoForm({ ...tipoForm, presencial: e.target.value === 'p' })} className={cn(inputCls, 'bg-slate-900')}>
                  <option value="p">Presencial</option><option value="o">Online</option>
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>A IA pede ao cliente</label>
              <ListaChips itens={tipoForm.pedir} onChange={pedir => setTipoForm({ ...tipoForm, pedir })} placeholder="Ex: Endereço" />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
              <Button variant="secondary" onClick={() => setTipoForm(null)}>Cancelar</Button>
              <Button onClick={salvarTipo}>Salvar</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
