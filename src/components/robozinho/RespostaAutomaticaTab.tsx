// Aba "Resposta automática" — o agente que responde sozinho no WhatsApp (nasce DESLIGADO).
// É separado das sugestões: as sugestões do chat funcionam com isso tudo desligado.
import React, { useMemo, useState } from 'react';
import { Power, Users, Ban, Clock, MessageCircle, PlayCircle, Plus, X, Trash2, PenLine, Wand2, Sparkles } from 'lucide-react';
import { GlassCard, Button, Badge, cn } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import { Toggle, LinhaToggle, TituloSecao, CampoTexto, inputCls, labelCls } from './ui';
import { useAgente } from './useAgente';
import {
  AgenteConfig, DIAS_SEMANA, DiaSemana, Periodo, ModoConversa, MODOS_CONVERSA,
  estaAberto, preencherVariaveis, dataChave, telefoneChave,
} from '../../lib/robozinhoAgente';

type RA = AgenteConfig['respostaAutomatica'];
const ICONE_MODO: Record<ModoConversa, any> = { manual: PenLine, sugestoes: Wand2, agente: Sparkles };

const Simulador = ({ ra }: { ra: RA }) => {
  const [dia, setDia] = useState(String(new Date().getDay()));
  const [hora, setHora] = useState('15:00');
  const agora = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + ((Number(dia) - d.getDay() + 7) % 7));
    const [h, m] = hora.split(':').map(Number);
    d.setHours(h || 0, m || 0, 0, 0);
    return d;
  }, [dia, hora]);
  const aberto = estaAberto(ra.horario, agora);
  const texto = preencherVariaveis(aberto ? ra.mensagens.boasVindas : ra.mensagens.foraDoHorario, ra.horario, agora);
  return (
    <GlassCard className="p-5 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={dia} onChange={e => setDia(e.target.value)} className={cn(inputCls, 'w-auto bg-slate-900')}>
          {[1, 2, 3, 4, 5, 6, 0].map(i => <option key={i} value={i}>{['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'][i]}</option>)}
        </select>
        <input type="time" value={hora} onChange={e => setHora(e.target.value)} className={cn(inputCls, 'w-auto')} />
        <Badge variant={aberto ? 'success' : 'error'}>{aberto ? 'Aberto' : 'Fechado'}</Badge>
      </div>
      <div className="bg-[#0b141a] rounded-2xl p-3 border border-white/10">
        <p className="text-[10px] text-white/40 text-center mb-2">Primeira mensagem que o cliente recebe</p>
        <div className="bg-[#005c4b] rounded-xl px-3 py-2 ml-auto max-w-[90%] text-xs text-white whitespace-pre-wrap">{texto}</div>
        {aberto && <p className="text-[10px] text-white/40 text-right mt-1">Em seguida a IA responde o que o cliente perguntou.</p>}
      </div>
    </GlassCard>
  );
};

const EditorPeriodos = ({ periodos, onChange }: { periodos: Periodo[]; onChange: (p: Periodo[]) => void }) => (
  <div className="flex flex-wrap items-center gap-2">
    {periodos.length === 0 && <span className="text-[11px] text-white/40">Fechado</span>}
    {periodos.map((p, i) => (
      <span key={i} className="flex items-center gap-1 bg-white/5 border border-white/10 rounded-xl px-2 py-1">
        <input type="time" value={p.de} onChange={e => onChange(periodos.map((x, j) => j === i ? { ...x, de: e.target.value } : x))} className="bg-transparent text-xs text-white outline-none" />
        <span className="text-white/40 text-xs">às</span>
        <input type="time" value={p.ate} onChange={e => onChange(periodos.map((x, j) => j === i ? { ...x, ate: e.target.value } : x))} className="bg-transparent text-xs text-white outline-none" />
        <button onClick={() => onChange(periodos.filter((_, j) => j !== i))} className="text-white/40 hover:text-rose-400" aria-label="Remover período"><X size={12} /></button>
      </span>
    ))}
    {periodos.length < 3 && (
      <button onClick={() => onChange([...periodos, { de: '08:00', ate: '12:00' }])} className="text-[11px] text-primary-300 hover:text-primary-200 flex items-center gap-1"><Plus size={12} /> período</button>
    )}
  </div>
);

export const RespostaAutomaticaTab = ({ robozinhoAtivo, onRobozinhoAtivo, widgetAtivo, onWidgetAtivo }: {
  robozinhoAtivo: boolean; onRobozinhoAtivo: (v: boolean) => void; widgetAtivo: boolean; onWidgetAtivo: (v: boolean) => void;
}) => {
  const { agente, atualizar } = useAgente();
  const ra = agente.respostaAutomatica;
  const [novoNumero, setNovoNumero] = useState('');
  const setRA = (mudar: (r: RA) => RA) => atualizar(a => ({ ...a, respostaAutomatica: mudar(a.respostaAutomatica) }));

  const ligarResposta = async (v: boolean) => {
    if (v && !(await showConfirm('Ligar a resposta automática? A partir de agora a IA responde SOZINHA os clientes nas conversas em modo "Agente de IA". Confira antes o modo padrão, o horário e a lista de exceções.'))) return;
    setRA(r => ({ ...r, ativa: v }));
  };

  const adicionarNumero = () => {
    const n = telefoneChave(novoNumero);
    if (n.length < 10) { showAlert('Digite o número com DDD.'); return; }
    if (ra.nuncaResponder.includes(n)) { setNovoNumero(''); return; }
    setRA(r => ({ ...r, nuncaResponder: [...r.nuncaResponder, n] }));
    setNovoNumero('');
  };

  const setDia = (dia: DiaSemana, p: Periodo[]) => setRA(r => ({ ...r, horario: { ...r.horario, dias: { ...r.horario.dias, [dia]: p } } }));
  const hoje = dataChave(new Date());
  const fechadoHoje = ra.horario.fechadoHoje === hoje;

  return (
    <div className="space-y-8 max-w-4xl">
      {/* Chave geral */}
      <GlassCard className={cn('p-5 border', ra.ativa ? 'border-emerald-500/40' : 'border-white/10')}>
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Power size={20} className={ra.ativa ? 'text-emerald-400' : 'text-white/40'} />
            <div>
              <p className="text-sm font-black text-white uppercase tracking-wider">Resposta do agente</p>
              <p className="text-[11px] text-white/50">
                {ra.ativa ? 'Ligada: a IA responde sozinha as conversas em modo Agente de IA (inclusive pelo modo padrão).' : 'Desligada: a IA só responde nas conversas em que você escolheu "Agente de IA" no chat. As sugestões continuam funcionando.'}
              </p>
            </div>
          </div>
          <Toggle ligado={ra.ativa} onChange={ligarResposta} />
        </div>
      </GlassCard>

      {/* Modo padrão */}
      <div className="space-y-3">
        <TituloSecao icon={MessageCircle} titulo="Modo padrão das conversas" descricao="Vale para as conversas em que ninguém escolheu o modo. Em cada conversa dá pra trocar pelo botão ao lado de Sugerir resposta." />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {MODOS_CONVERSA.map(m => {
            const I = ICONE_MODO[m.id];
            const sel = ra.modoPadrao === m.id;
            return (
              <button key={m.id} onClick={() => setRA(r => ({ ...r, modoPadrao: m.id }))}
                className={cn('p-4 rounded-2xl border text-left transition-all', sel ? 'border-primary-500 bg-primary-500/10' : 'border-white/10 bg-white/5 hover:border-white/20')}>
                <I size={18} className={sel ? 'text-primary-400' : 'text-white/50'} />
                <p className="text-sm font-bold text-white mt-2">{m.titulo}</p>
                <p className="text-[11px] text-white/50">{m.descricao}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Quem a IA responde */}
      <div className="space-y-3">
        <TituloSecao icon={Users} titulo="Quem a IA responde" descricao="Só conversas individuais (nunca grupos)." />
        <GlassCard className="p-5 space-y-4">
          <LinhaToggle borda={false} titulo="Meus contatos" descricao="Clientes que já estão cadastrados no CRM." ligado={ra.publico.contatos} onChange={v => setRA(r => ({ ...r, publico: { ...r.publico, contatos: v } }))} />
          <LinhaToggle titulo="Pessoas que vieram de anúncios" descricao="Mensagens que chegam marcadas como clique em anúncio do Facebook/Instagram." ligado={ra.publico.anuncios} onChange={v => setRA(r => ({ ...r, publico: { ...r.publico, anuncios: v } }))} />
          <LinhaToggle titulo="Todos os outros" descricao="Números novos que não são contato nem vieram de anúncio." ligado={ra.publico.outros} onChange={v => setRA(r => ({ ...r, publico: { ...r.publico, outros: v } }))} />
          <div className="pt-4 border-t border-white/5 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-bold text-white">Pausa depois que um atendente responde</p>
              <p className="text-[10px] text-white/40">Se alguém da equipe responder a conversa, a IA fica quieta nela por esse tempo.</p>
            </div>
            <div className="flex items-center gap-1.5">
              <input type="number" min={0} max={168} value={ra.pausaAposAtendenteHoras}
                onChange={e => setRA(r => ({ ...r, pausaAposAtendenteHoras: Math.max(0, Math.min(168, Number(e.target.value) || 0)) }))}
                className={cn(inputCls, 'w-20 text-center')} />
              <span className="text-xs text-white/50">horas</span>
            </div>
          </div>
        </GlassCard>
      </div>

      {/* Exceções */}
      <div className="space-y-3">
        <TituloSecao icon={Ban} titulo={`Nunca responder a (${ra.nuncaResponder.length})`} descricao="A IA nunca responde esses números, mesmo no modo Agente de IA." />
        <GlassCard className="p-5 space-y-3">
          <div className="flex gap-2">
            <input value={novoNumero} onChange={e => setNovoNumero(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') adicionarNumero(); }} placeholder="(93) 99999-9999" className={cn(inputCls, 'flex-1')} />
            <Button variant="secondary" icon={Plus} onClick={adicionarNumero}>Adicionar</Button>
          </div>
          {ra.nuncaResponder.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {ra.nuncaResponder.map(n => (
                <span key={n} className="text-[11px] bg-white/5 border border-white/10 rounded-full pl-2.5 pr-1 py-0.5 text-white/80 flex items-center gap-1">
                  {n}<button onClick={() => setRA(r => ({ ...r, nuncaResponder: r.nuncaResponder.filter(x => x !== n) }))} className="p-0.5 hover:text-rose-400" aria-label={`Remover ${n}`}><Trash2 size={11} /></button>
                </span>
              ))}
            </div>
          )}
        </GlassCard>
      </div>

      {/* Horário */}
      <div className="space-y-3">
        <TituloSecao icon={Clock} titulo="Horário de atendimento" descricao="Dentro do horário a IA responde normalmente. Fora dele manda só o aviso de fechado (uma vez por período) e a conversa fica aguardando a equipe." />
        <GlassCard className="p-5 space-y-4">
          <div className="flex gap-2">
            {(['sempre', 'selecionados'] as const).map(m => (
              <button key={m} onClick={() => setRA(r => ({ ...r, horario: { ...r.horario, modo: m } }))}
                className={cn('px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest', ra.horario.modo === m ? 'bg-primary-500 text-slate-950' : 'bg-white/5 text-white/40 hover:text-white')}>
                {m === 'sempre' ? 'Sempre' : 'Somente horários selecionados'}
              </button>
            ))}
          </div>
          {ra.horario.modo === 'selecionados' && (
            <>
              <div className="space-y-2">
                {DIAS_SEMANA.map(d => (
                  <div key={d.id} className="grid grid-cols-[80px_1fr] items-center gap-2">
                    <span className="text-xs text-white/70">{d.label}</span>
                    <EditorPeriodos periodos={ra.horario.dias[d.id] || []} onChange={p => setDia(d.id, p)} />
                  </div>
                ))}
              </div>
              <div className="pt-4 border-t border-white/5">
                <LinhaToggle borda={false} titulo="Fechado hoje (feriado)" descricao="Vale só para hoje; amanhã volta ao horário normal sozinho."
                  ligado={fechadoHoje} onChange={v => setRA(r => ({ ...r, horario: { ...r.horario, fechadoHoje: v ? hoje : null } }))} />
              </div>
            </>
          )}
        </GlassCard>
      </div>

      {/* Mensagens */}
      <div className="space-y-3">
        <TituloSecao icon={MessageCircle} titulo="Mensagens" descricao="Variáveis: {saudacao} (bom dia/boa tarde/boa noite), {volta} (quando vocês voltam), {horario} (horário de atendimento)." />
        <GlassCard className="p-5 space-y-4">
          <div>
            <label className={labelCls}>Boas-vindas (primeiro contato, loja aberta)</label>
            <CampoTexto linhas={2} valor={ra.mensagens.boasVindas} onSalvar={v => setRA(r => ({ ...r, mensagens: { ...r.mensagens, boasVindas: v } }))} />
          </div>
          <div>
            <label className={labelCls}>Fora do horário</label>
            <CampoTexto linhas={5} valor={ra.mensagens.foraDoHorario} onSalvar={v => setRA(r => ({ ...r, mensagens: { ...r.mensagens, foraDoHorario: v } }))} />
          </div>
        </GlassCard>
      </div>

      <div className="space-y-3">
        <TituloSecao icon={PlayCircle} titulo="Simular" descricao="Veja a primeira mensagem que o cliente receberia em cada dia e horário." />
        <Simulador ra={ra} />
      </div>

      {/* Configurações gerais do Robozinho */}
      <div className="space-y-3">
        <TituloSecao icon={Power} titulo="Robozinho" />
        <GlassCard className="p-5 space-y-4">
          <LinhaToggle borda={false} titulo="Robozinho Rafa ativo" descricao="Chave geral da resposta automática. Mesmo desligada, a conversa em que você escolheu Agente de IA no chat continua respondendo; sugestões e bots também funcionam."
            ligado={robozinhoAtivo} onChange={onRobozinhoAtivo} />
          <LinhaToggle titulo="Bolinha de chat flutuante" descricao="Mostra ou esconde a bolinha do Robozinho no canto da tela (assistente interno)."
            ligado={widgetAtivo} onChange={onWidgetAtivo} />
        </GlassCard>
      </div>
    </div>
  );
};
