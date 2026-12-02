// Editor visual de um bot (parecido com o Salesbot do Kommo): blocos ligados por setas.
// Arraste uma seta até um espaço vazio para escolher o próximo passo; clique num bloco para editar.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ReactFlow, ReactFlowProvider, Background, MiniMap, Handle, Position, useReactFlow, Panel, MarkerType,
  type Node, type Edge, type NodeProps, type Connection, type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowLeft, Save, Play, Trash2, Plus, X, Upload, AlertTriangle, Zap, Image as ImageIcon, Mic, Video, FileText, Square, Maximize2, Minimize2, Minus, Network, Code2, Download, Eye, List, Workflow, Pencil } from 'lucide-react';
import { Button, Badge, cn } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import { supabase } from '../../supabase';
import { Bot, Passo, TipoPasso, Gatilho, INFO_PASSO, saidasDoPasso, novoPasso, salvarBot, enviarMidiaBot, rotuloCondicao, guardarMidiaPorId } from '../../lib/bots';
import { Toggle, inputCls, labelCls } from '../robozinho/ui';
import { useGravadorAudio, formatarDuracao } from '../../lib/gravadorAudio';
import { SeletorMensagemRapida } from './SeletorMensagemRapida';
import { CampoComVariaveis } from './CampoComVariaveis';
import { organizarPassos, jsonDoBot, baixarJson, JanelaJson, PreviaBot, ListaDoBot, PreviaMidia, ordemDoFluxo, alturaEstimada } from './BotFerramentas';
import { FioBot, CORES_FIO, IconePasso, GRUPOS_MENU, type DadosFio } from './FioBot';

const TIPOS_MENU: TipoPasso[] = ['mensagem', 'reacao', 'pausa', 'condicao_ia', 'condicao', 'validacao', 'acao', 'iniciar_bot', 'fim'];
const INICIO_ID = '__inicio__';

const resumo = (p: Passo): string => {
  const d = p.dados || {};
  switch (p.tipo) {
    case 'mensagem': return [d.rapida ? `⚡ ${d.rapida.titulo || 'Mensagem rápida'}` : '', d.midia ? `[${d.midia.tipo}]` : d.midiaPendente ? `[${d.midiaPendente} — reenviar]` : '', d.texto || ''].filter(Boolean).join(' ') || 'Mensagem vazia';
    case 'reacao': return d.emoji || '👍';
    case 'pausa': return d.modo === 'condicoes' ? `O que vier primeiro: ${(d.condicoes || []).length} condição(ões)` : d.modo === 'resposta' ? 'Até o cliente responder' : d.modo === 'horario' ? 'Por horário' : `${Number(d.segundos) || 0} s`;
    case 'condicao_ia': return `${(d.opcoes || []).length} opção(ões)`;
    case 'condicao': return `${(d.regras || []).length} regra(s)`;
    case 'validacao': return `Formato: ${d.formato}`;
    case 'acao': return d.tipo === 'fechar_conversa' ? 'Fechar conversa' : `${d.tipo === 'tag_add' ? 'Adicionar etiqueta' : d.tipo === 'tag_remove' ? 'Remover etiqueta' : 'Mudar etapa'}: ${d.valorNome || d.valor || '—'}`;
    case 'iniciar_bot': return d.botNome || 'Escolha o bot';
    case 'fim': return d.depois === 'bot' ? `Para e inicia: ${d.botNome || 'escolha o bot'}` : 'Só parar';
    default: return '';
  }
};

// "+" no fim de cada saída livre (como no Kommo): abre o menu de próximo passo já ligado a ela.
const MaisContexto = React.createContext<(origem: { no: string; saida: string }, x: number, y: number) => void>(() => {});
const BotaoMais = ({ no, saida, cor }: { no: string; saida: string; cor: string }) => {
  const abrir = React.useContext(MaisContexto);
  return (
    <button type="button" title="Adicionar próximo passo" aria-label="Adicionar próximo passo"
      onClick={e => { e.stopPropagation(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); abrir({ no, saida }, r.right + 8, r.top - 8); }}
      className="nodrag nopan absolute -right-9 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full border bg-slate-900 flex items-center justify-center hover:scale-110 transition-transform z-10"
      style={{ borderColor: cor, color: cor }}>
      <Plus size={13} />
    </button>
  );
};

// "Ir para o passo nº": liga a saída a um card que já existe, pelo número que aparece no card.
const IrParaPasso = ({ numeroPorId, origem, onIr }: { numeroPorId: Map<string, number>; origem: { no: string; saida: string }; onIr: (id: string) => void }) => {
  const [valor, setValor] = useState('');
  const [erro, setErro] = useState('');
  const ir = () => {
    const n = Number(valor);
    const id = [...numeroPorId.entries()].find(([, num]) => num === n)?.[0];
    if (!n || !id) { setErro(`Não existe o passo ${valor || '?'}.`); return; }
    if (id === origem.no) { setErro('Esse é o próprio passo.'); return; }
    onIr(id);
  };
  return (
    <div className="border-t border-white/10 mt-1.5 pt-2 px-2 pb-1">
      <p className="text-[10px] uppercase tracking-wider text-white/30 pb-1">Ligar a um passo que já existe</p>
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-white/70 shrink-0">Ir para o passo</span>
        <input value={valor} onChange={e => { setValor(e.target.value.replace(/\D/g, '')); setErro(''); }} onKeyDown={e => { if (e.key === 'Enter') ir(); }}
          inputMode="numeric" placeholder="nº" className="w-14 h-7 rounded-lg bg-white/5 border border-white/15 text-center text-xs text-white outline-none focus:border-white/40" />
        <button onClick={ir} className="h-7 px-2 rounded-lg bg-white/10 text-xs text-white font-bold">Ir</button>
      </div>
      {erro && <p className="text-[10px] text-amber-300 pt-1">{erro}</p>}
    </div>
  );
};

const NoPasso = ({ data, selected }: NodeProps) => {
  const p = (data as any).passo as Passo;
  const numero = (data as any).numero as number | undefined;
  const coresSaida = ((data as any).coresSaida || {}) as Record<string, string>;
  const info = INFO_PASSO[p.tipo];
  const saidas = saidasDoPasso(p);
  const invalido = (p.tipo === 'mensagem' && !p.dados.texto && !p.dados.midia && !p.dados.rapida) || !!p.dados.midiaPendente;
  return (
    <div className={cn('rounded-xl bg-slate-900 border w-[260px] shadow-lg break-words', selected ? 'border-white' : 'border-white/15')}>
      <Handle type="target" id="entrada" position={Position.Left} style={{ background: info.cor, width: 14, height: 14 }} />
      <div className="px-3 py-2 rounded-t-xl text-[11px] font-black uppercase tracking-wider flex items-center justify-between gap-2" style={{ background: `${info.cor}26`, color: info.cor }}>
        <span className="flex items-center gap-2 min-w-0">
          {numero != null && <span className="min-w-[22px] h-[22px] px-1 rounded-md bg-black/40 text-white text-[11px] flex items-center justify-center tabular-nums">{numero}</span>}
          <IconePasso tipo={p.tipo} cor={info.cor} tamanho={20} />
          <span className="truncate">{info.nome}</span>
        </span>
        {invalido && <AlertTriangle size={12} className="text-amber-400" />}
      </div>
      {p.tipo === 'mensagem' && p.dados.midia?.url && <PreviaMidia midia={p.dados.midia} compacta />}
      <div className="px-3 py-2 text-[11px] text-white/70 line-clamp-3 whitespace-pre-wrap">{p.tipo === 'mensagem' && p.dados.midia?.url ? (p.dados.texto || '') || ' ' : resumo(p)}</div>
      {saidas.map((s) => (
        <div key={s.chave} className="relative px-3 py-1 border-t border-white/5 text-[10px] text-white/50 text-right pr-5">
          {s.rotulo || 'Próximo'}
          <Handle type="source" id={s.chave} position={Position.Right} style={{ background: coresSaida[s.chave] || info.cor, width: 14, height: 14 }} />
          {!p.saidas?.[s.chave] && <BotaoMais no={p.id} saida={s.chave} cor={info.cor} />}
        </div>
      ))}
    </div>
  );
};

const NoInicio = ({ data }: NodeProps) => (
  <div className="relative rounded-lg border border-emerald-500/60 bg-emerald-500/10 text-emerald-300 text-[11px] font-black uppercase tracking-wider px-3 py-1.5 flex items-center gap-1.5">
    <Play size={12} /> Iniciar robô
    <Handle type="source" id="proximo" position={Position.Right} style={{ background: '#34d399', width: 14, height: 14 }} />
    {!(data as any)?.ligado && <BotaoMais no={INICIO_ID} saida="proximo" cor="#34d399" />}
  </div>
);

const tiposNo = { passo: NoPasso, inicio: NoInicio };
const tiposFio = { fio: FioBot };

// ---------------- painel de edição ----------------
const Formulario = ({ passo, onChange, bots, etapas }: { passo: Passo; onChange: (p: Passo) => void; bots: Bot[]; etapas: { id: string; nome: string }[] }) => {
  const d = passo.dados;
  const set = (dados: Record<string, any>) => onChange({ ...passo, dados: { ...d, ...dados } });
  const [enviando, setEnviando] = useState(false);
  const arquivo = useRef<HTMLInputElement>(null);

  // Remover um item de lista reindexa as saídas (o1 vira o0 etc.).
  const removerItem = (lista: 'opcoes' | 'regras' | 'faixas' | 'condicoes', prefixo: string, i: number) => {
    const itens = [...(d[lista] || [])];
    itens.splice(i, 1);
    const saidas: Record<string, string | null> = { ...passo.saidas };
    const n = (d[lista] || []).length;
    for (let k = i; k < n; k++) saidas[`${prefixo}${k}`] = k + 1 < n ? passo.saidas[`${prefixo}${k + 1}`] ?? null : null;
    delete saidas[`${prefixo}${n - 1}`];
    onChange({ ...passo, dados: { ...d, [lista]: itens }, saidas });
  };

  const gravador = useGravadorAudio();
  const gravarAudio = async () => {
    if (!gravador.gravando) {
      try { await gravador.iniciar(); } catch (err: any) { showAlert(err?.message || 'Não foi possível gravar.'); }
      return;
    }
    const f = await gravador.parar();
    if (f) await enviarArquivo(f);
  };

  const subir = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) await enviarArquivo(f);
  };

  const enviarArquivo = async (f: File) => {
    if (f.size > 16 * 1024 * 1024) { showAlert('Arquivo muito grande (limite de 16 MB).'); return; }
    setEnviando(true);
    try {
      const midia = await enviarMidiaBot(f);
      onChange({ ...passo, dados: { ...d, midia, midiaPendente: undefined } });
      // Passo vindo do Kommo: guarda o arquivo pelo ID para as próximas importações.
      if (d.midiaKommo) guardarMidiaPorId(d.midiaKommo, midia).catch(err => console.warn('[bots] guardar mídia:', err));
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível enviar o arquivo.');
    } finally {
      setEnviando(false);
    }
  };

  switch (passo.tipo) {
    case 'mensagem':
      return (
        <div className="space-y-3">
          <SeletorMensagemRapida valor={d.rapida} onChange={rapida => set({ rapida })} />
          <div>
            <label className={labelCls}>{d.rapida ? 'Texto extra (opcional, vai depois da mensagem rápida)' : 'Texto'}</label>
            <CampoComVariaveis value={d.texto || ''} onChange={v => set({ texto: v })} rows={6} className={cn(inputCls, 'resize-y')} placeholder="Olá, {nome}! {saudacao}. Digite { para ver as variáveis." />
          </div>
          <div>
            <label className={labelCls}>Anexo (imagem, áudio, vídeo ou arquivo)</label>
            {d.midiaPendente && <p className="text-[11px] text-amber-300 mb-2 flex items-center gap-1"><AlertTriangle size={12} /> Veio sem o arquivo: envie o {d.midiaPendente} de novo.</p>}
            {d.midia ? (
              <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-white/5 border border-white/10">
                <a href={d.midia.url} target="_blank" rel="noreferrer" className="text-xs text-primary-300 truncate flex items-center gap-1.5">
                  {d.midia.tipo === 'imagem' ? <ImageIcon size={13} /> : d.midia.tipo === 'audio' ? <Mic size={13} /> : d.midia.tipo === 'video' ? <Video size={13} /> : <FileText size={13} />}
                  {d.midia.nome || d.midia.tipo}
                </a>
                <button onClick={() => set({ midia: undefined })} className="text-white/40 hover:text-rose-400" aria-label="Remover anexo"><X size={14} /></button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" icon={Upload} onClick={() => arquivo.current?.click()} disabled={enviando || gravador.gravando}>{enviando ? 'Enviando...' : 'Escolher arquivo'}</Button>
                <Button variant="secondary" icon={gravador.gravando ? Square : Mic} onClick={gravarAudio} disabled={enviando}
                  className={gravador.gravando ? 'text-rose-300 border-rose-500/40' : ''}>
                  {gravador.gravando ? `Parar ${formatarDuracao(gravador.segundos)}` : 'Gravar áudio'}
                </Button>
              </div>
            )}
            {d.midia?.url && <div className="mt-2 rounded-xl overflow-hidden border border-white/10"><PreviaMidia midia={d.midia} /></div>}
            <input ref={arquivo} type="file" className="hidden" accept="image/*,audio/*,video/*,application/pdf,.doc,.docx,.xls,.xlsx,.zip" onChange={subir} />
            {d.midia?.tipo === 'audio' && <p className="text-[10px] text-white/40 mt-1">O cliente recebe como áudio gravado (nota de voz), não como arquivo.</p>}
          </div>
          <div>
            <label className={labelCls}>Antes de enviar, mostrar "{d.midia?.tipo === 'audio' ? 'gravando áudio' : 'digitando'}..." por</label>
            <div className="flex items-center gap-2">
              <input type="number" min={0} max={15} value={d.simular ?? (d.midia?.tipo === 'audio' ? 3 : 0)} onChange={e => set({ simular: Math.min(15, Math.max(0, Number(e.target.value) || 0)) })} className={cn(inputCls, 'w-24')} />
              <span className="text-xs text-white/50">segundos (0 a 15)</span>
            </div>
          </div>
        </div>
      );
    case 'reacao':
      return (
        <div>
          <label className={labelCls}>Emoji</label>
          <div className="flex gap-2 flex-wrap">
            {['👍', '❤️', '😊', '🙏', '👏', '🎨', '✅'].map(e => (
              <button key={e} onClick={() => set({ emoji: e })} className={cn('text-xl w-10 h-10 rounded-xl border', d.emoji === e ? 'border-primary-500 bg-primary-500/10' : 'border-white/10')}>{e}</button>
            ))}
          </div>
        </div>
      );
    case 'pausa': {
      const unidade = d.unidade || 'seg';
      const mult: Record<string, number> = { seg: 1, min: 60, hora: 3600, dia: 86400 };
      return (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Esperar</label>
            <select value={d.modo || 'tempo'} onChange={e => onChange({ ...passo, dados: { ...d, modo: e.target.value, faixas: d.faixas || [{ de: '08:30', ate: '12:00', dias: [1, 2, 3, 4, 5, 6] }], condicoes: d.condicoes || [{ tipo: 'resposta' }, { tipo: 'tempo', segundos: 3600 }] }, saidas: {} })} className={cn(inputCls, 'bg-slate-900')}>
              <option value="condicoes">Várias condições (a primeira que acontecer)</option>
              <option value="tempo">Um tempo</option>
              <option value="resposta">Até o cliente responder</option>
              <option value="horario">Pelo horário</option>
            </select>
          </div>
          {d.modo === 'condicoes' && (
            <div className="space-y-2">
              <p className="text-[10px] text-white/40">Segue pela condição que acontecer primeiro. Cada uma tem a sua seta.</p>
              {(d.condicoes || []).map((c: any, i: number) => {
                const trocar = (novo: any) => set({ condicoes: d.condicoes.map((x: any, j: number) => j === i ? novo : x) });
                const unidadeC = c.unidade || (c.segundos % 86400 === 0 ? 'dia' : c.segundos % 3600 === 0 ? 'hora' : c.segundos % 60 === 0 ? 'min' : 'seg');
                return (
                  <div key={i} className="p-2 rounded-xl bg-white/5 border border-white/10 space-y-2">
                    <div className="flex items-center gap-2">
                      <select value={c.tipo} onChange={e => trocar(e.target.value === 'tempo' ? { tipo: 'tempo', segundos: 3600 } : e.target.value === 'horario' ? { tipo: 'horario', de: '08:30', ate: '18:00', dias: [1, 2, 3, 4, 5, 6] } : { tipo: 'resposta' })} className={cn(inputCls, 'bg-slate-900 text-xs py-1.5')}>
                        <option value="resposta">Mensagem recebida</option>
                        <option value="tempo">Tempo (cronômetro)</option>
                        <option value="horario">Horário de funcionamento</option>
                      </select>
                      <button onClick={() => removerItem('condicoes', 'c', i)} className="text-white/40 hover:text-rose-400" aria-label="Remover condição"><Trash2 size={13} /></button>
                    </div>
                    {c.tipo === 'tempo' && (
                      <div className="flex gap-2">
                        <input type="number" min={1} value={Math.round((Number(c.segundos) || 0) / mult[unidadeC])} onChange={e => trocar({ ...c, unidade: unidadeC, segundos: Math.max(1, Number(e.target.value) || 1) * mult[unidadeC] })} className={inputCls} />
                        <select value={unidadeC} onChange={e => trocar({ ...c, unidade: e.target.value, segundos: Math.max(1, Math.round((Number(c.segundos) || 0) / mult[unidadeC])) * mult[e.target.value] })} className={cn(inputCls, 'bg-slate-900 w-28')}>
                          <option value="seg">segundos</option><option value="min">minutos</option><option value="hora">horas</option><option value="dia">dias</option>
                        </select>
                      </div>
                    )}
                    {c.tipo === 'horario' && (
                      <>
                        <div className="flex items-center gap-2">
                          <input type="time" value={c.de} onChange={e => trocar({ ...c, de: e.target.value })} className={inputCls} />
                          <span className="text-white/40 text-xs">às</span>
                          <input type="time" value={c.ate} onChange={e => trocar({ ...c, ate: e.target.value })} className={inputCls} />
                        </div>
                        <div className="flex gap-1">
                          {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((l, dia) => {
                            const on = (c.dias || []).includes(dia);
                            return <button key={dia} onClick={() => trocar({ ...c, dias: on ? c.dias.filter((y: number) => y !== dia) : [...(c.dias || []), dia] })}
                              className={cn('w-7 h-7 rounded-lg text-[10px] font-black', on ? 'bg-primary-500 text-slate-950' : 'bg-white/5 text-white/40')}>{l}</button>;
                          })}
                        </div>
                      </>
                    )}
                    <p className="text-[10px] text-white/40">Seta: {rotuloCondicao(c)}</p>
                  </div>
                );
              })}
              <Button variant="secondary" icon={Plus} onClick={() => set({ condicoes: [...(d.condicoes || []), { tipo: 'tempo', segundos: 3600 }] })}>Condição</Button>
            </div>
          )}
          {(d.modo || 'tempo') === 'tempo' && (
            <div className="flex gap-2">
              <input type="number" min={1} value={Math.round((Number(d.segundos) || 0) / mult[unidade])} onChange={e => set({ segundos: Math.max(1, Number(e.target.value) || 1) * mult[unidade] })} className={inputCls} />
              <select value={unidade} onChange={e => set({ unidade: e.target.value, segundos: Math.max(1, Math.round((Number(d.segundos) || 0) / mult[unidade])) * mult[e.target.value] })} className={cn(inputCls, 'bg-slate-900 w-32')}>
                <option value="seg">segundos</option><option value="min">minutos</option><option value="hora">horas</option><option value="dia">dias</option>
              </select>
            </div>
          )}
          {d.modo === 'resposta' && (
            <div>
              <label className={labelCls}>Se não responder em (horas)</label>
              <input type="number" min={0} step={0.5} value={(Number(d.timeoutSegundos) || 0) / 3600} onChange={e => set({ timeoutSegundos: Math.max(0, Number(e.target.value) || 0) * 3600 })} className={inputCls} />
              <p className="text-[10px] text-white/40 mt-1">0 = espera para sempre.</p>
            </div>
          )}
          {d.modo === 'horario' && (
            <div className="space-y-2">
              <p className="text-[10px] text-white/40">Segue pela faixa em que o horário atual estiver. Fora de todas: segue pela saída "Fora dos horários" se ela estiver ligada; senão, espera a próxima faixa abrir.</p>
              {(d.faixas || []).map((f: any, i: number) => (
                <div key={i} className="p-2 rounded-xl bg-white/5 border border-white/10 space-y-2">
                  <div className="flex items-center gap-2">
                    <input type="time" value={f.de} onChange={e => set({ faixas: d.faixas.map((x: any, j: number) => j === i ? { ...x, de: e.target.value } : x) })} className={inputCls} />
                    <span className="text-white/40 text-xs">às</span>
                    <input type="time" value={f.ate} onChange={e => set({ faixas: d.faixas.map((x: any, j: number) => j === i ? { ...x, ate: e.target.value } : x) })} className={inputCls} />
                    <button onClick={() => removerItem('faixas', 'f', i)} className="text-white/40 hover:text-rose-400" aria-label="Remover faixa"><Trash2 size={13} /></button>
                  </div>
                  <div className="flex gap-1">
                    {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((l, dia) => {
                      const on = (f.dias || []).includes(dia);
                      return <button key={dia} onClick={() => set({ faixas: d.faixas.map((x: any, j: number) => j === i ? { ...x, dias: on ? x.dias.filter((y: number) => y !== dia) : [...(x.dias || []), dia] } : x) })}
                        className={cn('w-7 h-7 rounded-lg text-[10px] font-black', on ? 'bg-primary-500 text-slate-950' : 'bg-white/5 text-white/40')}>{l}</button>;
                    })}
                  </div>
                </div>
              ))}
              <Button variant="secondary" icon={Plus} onClick={() => set({ faixas: [...(d.faixas || []), { de: '14:00', ate: '18:30', dias: [1, 2, 3, 4, 5] }] })}>Faixa</Button>
            </div>
          )}
        </div>
      );
    }
    case 'condicao_ia':
      return (
        <div className="space-y-2">
          <p className="text-[10px] text-white/40">A IA lê a última mensagem do cliente e escolhe a primeira opção que combinar.</p>
          {(d.opcoes || []).map((o: any, i: number) => (
            <div key={i} className="flex gap-2">
              <textarea value={o.descricao} onChange={e => set({ opcoes: d.opcoes.map((x: any, j: number) => j === i ? { descricao: e.target.value } : x) })} rows={2} className={cn(inputCls, 'resize-y')} placeholder="O cliente quer fazer um orçamento" />
              <button onClick={() => removerItem('opcoes', 'o', i)} className="text-white/40 hover:text-rose-400" aria-label="Remover opção"><Trash2 size={13} /></button>
            </div>
          ))}
          <Button variant="secondary" icon={Plus} onClick={() => set({ opcoes: [...(d.opcoes || []), { descricao: '' }] })}>Opção</Button>
        </div>
      );
    case 'condicao':
      return (
        <div className="space-y-2">
          <p className="text-[10px] text-white/40">Confere o texto da última mensagem do cliente (sem diferenciar maiúscula e acento).</p>
          {(d.regras || []).map((r: any, i: number) => (
            <div key={i} className="flex gap-2">
              <select value={r.operador} onChange={e => set({ regras: d.regras.map((x: any, j: number) => j === i ? { ...x, operador: e.target.value } : x) })} className={cn(inputCls, 'bg-slate-900 w-32')}>
                {['contém', 'igual', 'começa com', 'termina com'].map(o => <option key={o}>{o}</option>)}
              </select>
              <input value={r.valor} onChange={e => set({ regras: d.regras.map((x: any, j: number) => j === i ? { ...x, valor: e.target.value } : x) })} className={inputCls} placeholder="orçamento" />
              <button onClick={() => removerItem('regras', 'r', i)} className="text-white/40 hover:text-rose-400" aria-label="Remover regra"><Trash2 size={13} /></button>
            </div>
          ))}
          <Button variant="secondary" icon={Plus} onClick={() => set({ regras: [...(d.regras || []), { operador: 'contém', valor: '' }] })}>Regra</Button>
        </div>
      );
    case 'validacao':
      return (
        <div>
          <label className={labelCls}>A última mensagem do cliente deve ser</label>
          <select value={d.formato} onChange={e => set({ formato: e.target.value })} className={cn(inputCls, 'bg-slate-900')}>
            <option value="telefone">Telefone</option><option value="email">E-mail</option><option value="numero">Número</option><option value="cpf_cnpj">CPF ou CNPJ</option><option value="data">Data (dd/mm/aaaa)</option>
          </select>
        </div>
      );
    case 'acao':
      return (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Ação</label>
            <select value={d.tipo} onChange={e => set({ tipo: e.target.value, valor: '', valorNome: '' })} className={cn(inputCls, 'bg-slate-900')}>
              <option value="tag_add">Adicionar etiqueta</option><option value="tag_remove">Remover etiqueta</option><option value="etapa">Mudar etapa do funil</option><option value="fechar_conversa">Fechar conversa</option>
            </select>
          </div>
          {d.tipo === 'fechar_conversa' ? (
            <p className="text-[11px] text-white/50 leading-relaxed">Fecha a conversa sem mudar a etapa do lead. A próxima mensagem do cliente conta como conversa nova. Este bot continua pelo "Próximo", se estiver ligado.</p>
          ) : d.tipo === 'etapa' ? (
            <select value={d.valor} onChange={e => set({ valor: e.target.value, valorNome: etapas.find(x => x.id === e.target.value)?.nome || '' })} className={cn(inputCls, 'bg-slate-900')}>
              <option value="">Escolha a etapa</option>
              {etapas.map(x => <option key={x.id} value={x.id}>{x.nome}</option>)}
            </select>
          ) : (
            <input value={d.valor} onChange={e => set({ valor: e.target.value })} className={inputCls} placeholder="ORCAMENTO" />
          )}
        </div>
      );
    case 'iniciar_bot':
      return (
        <div>
          <label className={labelCls}>Bot</label>
          <select value={d.botId} onChange={e => set({ botId: e.target.value, botNome: bots.find(b => b.id === e.target.value)?.nome || '' })} className={cn(inputCls, 'bg-slate-900')}>
            <option value="">Escolha</option>
            {bots.map(b => <option key={b.id} value={b.id}>{b.nome}{b.ativo ? '' : ' (desligado)'}</option>)}
          </select>
          <p className="text-[11px] text-white/50 leading-relaxed mt-2">Ligue a saída <b className="text-white/70">"Quando o outro bot terminar"</b> para este bot continuar depois. Sem ela, a conversa passa de vez para o outro bot. O bot chamado roda mesmo se estiver desligado.</p>
        </div>
      );
    case 'fim':
      return (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Ao finalizar</label>
            <div className="grid grid-cols-2 gap-1.5">
              {([['parar', 'Só parar'], ['bot', 'Parar e iniciar outro bot']] as const).map(([v, t]) => (
                <button key={v} type="button" onClick={() => set({ depois: v })}
                  className={cn('h-9 px-2 rounded-xl border text-[11px] font-bold', (d.depois || 'parar') === v ? 'bg-white/10 border-white/40 text-white' : 'bg-white/5 border-white/10 text-white/60 hover:text-white')}>{t}</button>
              ))}
            </div>
          </div>
          {d.depois === 'bot' ? (
            <div>
              <label className={labelCls}>Bot</label>
              <select value={d.botId || ''} onChange={e => set({ botId: e.target.value, botNome: bots.find(b => b.id === e.target.value)?.nome || '' })} className={cn(inputCls, 'bg-slate-900')}>
                <option value="">Escolha</option>
                {bots.map(b => <option key={b.id} value={b.id}>{b.nome}{b.ativo ? '' : ' (desligado)'}</option>)}
              </select>
            </div>
          ) : <p className="text-xs text-white/50">Encerra o bot nessa conversa.</p>}
        </div>
      );
    default:
      return <p className="text-xs text-white/50">Encerra o bot nessa conversa.</p>;
  }
};

// ---------------- editor ----------------
const EditorInterno = ({ bot, bots, onVoltar }: { bot: Bot; bots: Bot[]; onVoltar: (salvou: boolean) => void }) => {
  const [nome, setNome] = useState(bot.nome);
  const [ativo, setAtivo] = useState(bot.ativo);
  const [gatilhos, setGatilhos] = useState<Gatilho[]>(bot.gatilhos);
  const [passos, setPassos] = useState<Passo[]>(bot.passos);
  const [inicio, setInicio] = useState<string | null>(bot.inicio);
  const [selecionado, setSelecionado] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; origem?: { no: string; saida: string } } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [alterado, setAlterado] = useState(false);
  const [etapas, setEtapas] = useState<{ id: string; nome: string }[]>([]);
  const origemConexao = useRef<{ no: string; saida: string } | null>(null);
  const { screenToFlowPosition, zoomIn, zoomOut, fitView } = useReactFlow();
  const [telaCheia, setTelaCheia] = useState(false);
  const [jsonAberto, setJsonAberto] = useState(false);
  const [previaAberta, setPreviaAberta] = useState(false);
  const [visao, setVisao] = useState<'fluxo' | 'lista'>(() => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches ? 'lista' : 'fluxo'));
  const ajustarTela = () => setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 60);
  useEffect(() => { ajustarTela(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [telaCheia, visao]);
  // Tela cheia: o editor vai para o <body> (fora do layout do CRM, que prende o "fixed") e, no
  // computador, também pede a tela cheia do navegador. Esc ou o botão saem.
  useEffect(() => {
    if (!telaCheia) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setTelaCheia(false); };
    const saiuDoNavegador = () => { if (!document.fullscreenElement) setTelaCheia(false); };
    window.addEventListener('keydown', esc);
    document.addEventListener('fullscreenchange', saiuDoNavegador);
    try { if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); } catch { /* sem suporte (iPhone) */ }
    return () => {
      window.removeEventListener('keydown', esc);
      document.removeEventListener('fullscreenchange', saiuDoNavegador);
      try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch { /* ok */ }
    };
  }, [telaCheia]);

  useEffect(() => {
    (async () => {
      const [{ data: est }, { data: fun }] = await Promise.all([
        supabase.from('funnel_stages').select('id, name, funnel_id'),
        supabase.from('funnels').select('id, name'),
      ]);
      const nomeFunil = Object.fromEntries((fun || []).map((f: any) => [f.id, f.name]));
      setEtapas((est || []).map((e: any) => ({ id: e.id, nome: `${nomeFunil[e.funnel_id] ? `${nomeFunil[e.funnel_id]} › ` : ''}${e.name}` })));
    })().catch(err => console.warn('[bots] etapas não carregadas:', err));
  }, []);

  const mudar = (f: () => void) => { f(); setAlterado(true); };

  // Números curtos e automáticos, pela ordem do fluxo (1 = primeiro passo). Mudam quando o fluxo muda;
  // as ligações são pelo card (id), então "ir para o passo 5" acompanha o card mesmo se ele virar o 6.
  const numeroPorId = useMemo(() => new Map(ordemDoFluxo(passos, inicio).map((o, i) => [o.passo.id, i + 1])), [passos, inicio]);

  // Fio clicado: 1º clique leva ao destino, 2º clique volta para a origem.
  const [focoFio, setFocoFio] = useState<{ id: string; em: 'destino' | 'origem' } | null>(null);

  // Cor de cada fio (por saída) — paleta de cores bem diferentes.
  const coresFio = useMemo(() => {
    // Cor de cada saída pela ordem dos cards (ordem em que foram criados) e das saídas dentro do card.
    // Card novo entra no fim, então as cores dos fios que já existem não mudam.
    const mapa = new Map<string, string>();
    if (inicio) mapa.set(`${INICIO_ID}:proximo`, '#34d399');
    let n = 0;
    passos.forEach(p => saidasDoPasso(p).forEach(sd => mapa.set(`${p.id}:${sd.chave}`, CORES_FIO[n++ % CORES_FIO.length])));
    return mapa;
  }, [passos, inicio]);

  const nos: Node[] = useMemo(() => {
    const xMin = passos.length ? Math.min(...passos.map(p => p.x)) : 0;
    const yInicio = passos.find(p => p.id === inicio)?.y ?? 0;
    return [
      { id: INICIO_ID, type: 'inicio', position: { x: xMin - 220, y: yInicio }, data: { ligado: !!inicio }, deletable: false },
      ...passos.map(p => ({
        id: p.id, type: 'passo', position: { x: p.x, y: p.y }, selected: p.id === selecionado,
        data: { passo: p, numero: numeroPorId.get(p.id), coresSaida: Object.fromEntries(saidasDoPasso(p).map(sd => [sd.chave, coresFio.get(`${p.id}:${sd.chave}`) || INFO_PASSO[p.tipo].cor])) },
      })),
    ];
  }, [passos, inicio, selecionado, numeroPorId, coresFio]);

  const setas: Edge[] = useMemo(() => {
    const lista: Edge[] = [];
    // Área ocupada pelos cards: os fios de volta passam por fora dela.
    const xMin = passos.length ? Math.min(...passos.map(p => p.x)) : 0;
    const limites = passos.length ? {
      minX: Math.min(xMin - 220, ...passos.map(p => p.x)),
      maxX: Math.max(...passos.map(p => p.x + 260)),
      minY: Math.min(...passos.map(p => p.y)),
      maxY: Math.max(...passos.map(p => p.y + alturaEstimada(p))),
    } : undefined;
    const porId = new Map<string, Passo>(passos.map(p => [p.id, p]));
    let faixa = 0;
    const fio = (id: string, source: string, sourceHandle: string, target: string, cor: string, fora: boolean): Edge => {
      const destaque = focoFio?.id === id;
      const dados: DadosFio = { cor, fora, limites, faixa: fora ? faixa++ : 0, destaque, apagado: !!focoFio && !destaque };
      return {
        id, source, sourceHandle, target, targetHandle: 'entrada', type: 'fio', data: dados as any,
        reconnectable: source === INICIO_ID ? false : 'target',
        markerEnd: { type: MarkerType.ArrowClosed, color: cor, width: 16, height: 16 },
      };
    };
    if (inicio) lista.push(fio(`${INICIO_ID}-${inicio}`, INICIO_ID, 'proximo', inicio, '#34d399', false));
    passos.forEach(p => (Object.entries(p.saidas || {}) as [string, string | null][]).forEach(([k, alvo]) => {
      if (!alvo || !saidasDoPasso(p).some(sd => sd.chave === k)) return;
      const destino = porId.get(alvo);
      // Volta (destino à esquerda ou na mesma coluna): contorna por fora.
      const fora = !!destino && destino.x < p.x + 140;
      lista.push(fio(`${p.id}-${k}-${alvo}`, p.id, k, alvo, coresFio.get(`${p.id}:${k}`) || INFO_PASSO[p.tipo].cor, fora));
    }));
    return lista;
  }, [passos, inicio, coresFio, focoFio]);

  // Clique no fio: vai ao card de destino; clicando de novo no mesmo fio, volta para a origem.
  const aoClicarFio = (_: any, e: Edge) => {
    const irPara = (id: string) => fitView({ nodes: [{ id }], maxZoom: 1, padding: 0.8, duration: 450 });
    if (focoFio?.id === e.id && focoFio.em === 'destino') { setFocoFio({ id: e.id, em: 'origem' }); irPara(e.source); }
    else { setFocoFio({ id: e.id, em: 'destino' }); irPara(e.target); }
  };

  // Arrastar a ponta de um fio para outro card troca o destino.
  const aoReligar = (antigo: Edge, nova: Connection) => {
    if (!nova.target || nova.target === antigo.source || nova.target === INICIO_ID) return;
    ligar({ no: antigo.source, saida: antigo.sourceHandle || 'proximo' }, nova.target);
  };

  const ligar = (origem: { no: string; saida: string }, alvo: string | null) => {
    if (origem.no === INICIO_ID) setInicio(alvo);
    else setPassos(ps => ps.map(p => p.id === origem.no ? { ...p, saidas: { ...p.saidas, [origem.saida]: alvo } } : p));
    setAlterado(true);
  };

  const onNodesChange = useCallback((conjunto: any) => {
    // @xyflow/react v13 entrega um NodeChangeset (não mais um array).
    const mud: NodeChange[] = Array.isArray(conjunto) ? conjunto : (conjunto?.toArray?.() ?? Array.from(conjunto ?? []));
    const pos: Record<string, { x: number; y: number }> = {};
    mud.forEach((m: any) => { if (m.type === 'position' && m.position) pos[m.id] = m.position; });
    if (Object.keys(pos).length) {
      setPassos(ps => ps.map(p => pos[p.id] ? { ...p, x: Math.round(pos[p.id].x), y: Math.round(pos[p.id].y) } : p));
    }
    const removidos = mud.filter(m => m.type === 'remove').map((m: any) => m.id).filter(id => id !== INICIO_ID);
    if (removidos.length) mudar(() => {
      setPassos(ps => ps.filter(p => !removidos.includes(p.id)).map(p => ({ ...p, saidas: Object.fromEntries(Object.entries(p.saidas).map(([k, v]) => [k, v && removidos.includes(v) ? null : v])) })));
      setInicio(i => (i && removidos.includes(i) ? null : i));
      setSelecionado(null);
    });
  }, []);

  const onConnect = (c: Connection) => { if (c.source && c.target && c.source !== c.target) ligar({ no: c.source, saida: c.sourceHandle || 'proximo' }, c.target); };

  const onEdgesDelete = (removidas: Edge[]) => removidas.forEach(e => ligar({ no: e.source, saida: e.sourceHandle || 'proximo' }, null));

  const adicionar = (tipo: TipoPasso) => {
    if (!menu) return;
    const doPasso = menu.origem && passos.find(p => p.id === menu.origem!.no);
    const ultimo = passos[passos.length - 1];
    const iSaida = doPasso ? Math.max(0, saidasDoPasso(doPasso).findIndex(x => x.chave === menu.origem!.saida)) : 0;
    const pos = menu.origem?.no === INICIO_ID ? { x: (passos[0]?.x ?? 300), y: passos[0]?.y ?? 0 }
      : (menu as any).aoLado && doPasso ? { x: doPasso.x + 330, y: doPasso.y + iSaida * 60 }
      : visao === 'lista' ? { x: (ultimo?.x ?? 0) + 320, y: ultimo?.y ?? 0 }
      : screenToFlowPosition({ x: menu.x, y: menu.y });
    const novo = novoPasso(tipo, Math.round(pos.x), Math.round(pos.y));
    setPassos(ps => [...ps, novo]);
    if (menu.origem) ligar(menu.origem, novo.id);
    if (visao === 'fluxo') setTimeout(() => fitView({ nodes: [{ id: novo.id }, ...(menu.origem && menu.origem.no !== INICIO_ID ? [{ id: menu.origem.no }] : [])], maxZoom: 1, padding: 0.4, duration: 300 }), 80);
    else if (!inicio && passos.length === 0) setInicio(novo.id);
    setSelecionado(novo.id);
    setMenu(null);
    setAlterado(true);
  };

  const passoSel = passos.find(p => p.id === selecionado) || null;
  // Celular: gatilhos ficam recolhidos num botão; o painel de edição abre como gaveta de baixo.
  const celular = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches;
  const [gatilhosAberto, setGatilhosAberto] = useState(!celular);
  // Próximo passo sem arrastar seta (bom no celular): abre o menu ligado à saída escolhida.
  const adicionarProximo = (saida: string) => {
    if (!passoSel) return;
    setMenu({ x: window.innerWidth / 2 - 112, y: Math.max(80, window.innerHeight / 2 - 190), origem: { no: passoSel.id, saida }, aoLado: true } as any);
  };

  // Salvar NÃO fecha o editor: grava e continua aqui. O id volta do banco para que o 2º "Salvar"
  // de um bot novo atualize o mesmo bot (e não crie uma cópia).
  const [botId, setBotId] = useState<string | undefined>(bot.id || undefined);
  const salvouAlguma = useRef(false);
  const [salvoAgora, setSalvoAgora] = useState(false);
  const salvar = async () => {
    if (!nome.trim()) { showAlert('Dê um nome ao bot.'); return; }
    if (ativo && !inicio) { showAlert('Ligue o "Iniciar robô" a um passo antes de ativar.'); return; }
    setSalvando(true);
    try {
      const id = await salvarBot({ id: botId, nome, ativo, gatilhos, inicio, passos, lancados: bot.lancados, concluidos: bot.concluidos });
      setBotId(id);
      salvouAlguma.current = true;
      setAlterado(false);
      setSalvoAgora(true);
      setTimeout(() => setSalvoAgora(false), 2000);
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível salvar o bot.');
    } finally {
      setSalvando(false);
    }
  };

  const voltar = async () => {
    if (alterado && !(await showConfirm('Sair sem salvar as alterações?'))) return;
    onVoltar(salvouAlguma.current);
  };

  const conteudo = (
    // Igual ao Kommo: o editor abre por cima de tudo (sem o menu lateral e o topo do CRM).
    // O botão "tela cheia" ainda tira as barras do navegador.
    <div className="fixed inset-0 z-[250] h-[100dvh] w-screen flex flex-col overflow-hidden bg-slate-950">
      {/* barra do topo */}
      <div className="flex flex-wrap items-center gap-2 md:gap-3 px-3 md:px-4 py-2.5 md:py-3 border-b border-white/10 bg-slate-900/80">
        <button onClick={voltar} className="text-white/60 hover:text-white p-1" aria-label="Voltar"><ArrowLeft size={18} /></button>
        {/* Nome do bot: campo editável de verdade (antes parecia só um título) */}
        <label className="flex items-center gap-1.5 flex-1 md:flex-none min-w-[140px] md:min-w-[260px] h-9 px-2.5 rounded-xl bg-white/5 border border-white/10 focus-within:border-white/40 cursor-text" title="Clique para mudar o nome do bot">
          <Pencil size={13} className="text-white/40 shrink-0" />
          <input value={nome} onChange={e => mudar(() => setNome(e.target.value))} placeholder="Nome do bot" aria-label="Nome do bot"
            className="bg-transparent text-white font-bold tracking-wide outline-none w-full text-sm" />
        </label>
        <div className="flex items-center gap-2 ml-auto flex-wrap justify-end">
          <div className="flex rounded-xl border border-white/10 overflow-hidden h-8">
            <button onClick={() => setVisao('fluxo')} className={cn('px-2.5 text-xs font-bold flex items-center gap-1', visao === 'fluxo' ? 'bg-white/10 text-white' : 'text-white/50')} title="Blocos ligados por setas"><Workflow size={13} /> Fluxo</button>
            <button onClick={() => setVisao('lista')} className={cn('px-2.5 text-xs font-bold flex items-center gap-1', visao === 'lista' ? 'bg-white/10 text-white' : 'text-white/50')} title="Passos em ordem (melhor no celular)"><List size={13} /> Lista</button>
          </div>
          <button onClick={() => setGatilhosAberto(v => !v)} className={cn('h-8 px-2.5 rounded-xl border text-xs font-bold flex items-center gap-1', gatilhosAberto ? 'bg-amber-500/15 border-amber-500/40 text-amber-200' : 'bg-white/5 border-white/10 text-white/70')}>
            <Zap size={13} /> Gatilhos{gatilhos.length ? ` · ${gatilhos.length}` : ''}
          </button>
          <span className="text-[10px] font-black uppercase tracking-widest text-white/50">{ativo ? 'Ativo' : 'Desligado'}</span>
          <Toggle ligado={ativo} onChange={v => mudar(() => setAtivo(v))} />
          <Button variant="secondary" icon={Plus} onClick={() => setMenu({ x: window.innerWidth / 2, y: window.innerHeight / 2 })}>Passo</Button>
          {/* Cancelar: sai sem salvar nada, sem perguntar (o que não foi salvo é descartado). */}
          <button type="button" onClick={() => onVoltar(salvouAlguma.current)} className="h-9 px-3 rounded-xl text-xs font-bold text-white/60 hover:text-white hover:bg-white/5 border border-white/10" title="Sair sem salvar">Cancelar</button>
          <Button icon={Save} onClick={salvar} disabled={salvando}>{salvando ? 'Salvando...' : salvoAgora ? 'Salvo ✓' : 'Salvar'}</Button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0">
        <div className="flex-1 relative" onClick={() => setMenu(null)}>
          {/* Gatilhos (como no Kommo) */}
          {gatilhosAberto && <div className="absolute top-3 left-3 right-3 md:right-auto z-10 md:w-64 rounded-xl bg-slate-900/95 border border-white/10 p-3 space-y-2" onClick={e => e.stopPropagation()}>
            <p className="text-xs font-black text-white flex items-center gap-1.5"><Zap size={13} className="text-amber-400" /> Gatilhos
              <button onClick={() => setGatilhosAberto(false)} className="ml-auto text-white/40 hover:text-white" aria-label="Fechar gatilhos"><X size={13} /></button></p>
            <p className="text-[10px] text-white/40">Quando o bot começa sozinho.</p>
            {gatilhos.map((g, i) => (
              <div key={i} className="flex gap-1.5 items-center">
                <select value={g.tipo} onChange={e => mudar(() => setGatilhos(gatilhos.map((x, j) => j === i ? { tipo: e.target.value as any } : x)))} className={cn(inputCls, 'bg-slate-900 text-xs py-1.5')}>
                  <option value="nova_conversa">Qualquer nova conversa</option>
                  <option value="palavra_chave">Palavra-chave</option>
                  <option value="manual">Manual (pelo chat)</option>
                </select>
                <button onClick={() => mudar(() => setGatilhos(gatilhos.filter((_, j) => j !== i)))} className="text-white/40 hover:text-rose-400" aria-label="Remover gatilho"><X size={13} /></button>
              </div>
            ))}
            {gatilhos.map((g, i) => g.tipo === 'palavra_chave' && (
              <input key={`v${i}`} value={g.valor || ''} onChange={e => mudar(() => setGatilhos(gatilhos.map((x, j) => j === i ? { ...x, valor: e.target.value } : x)))} placeholder="orçamento, preço" className={cn(inputCls, 'text-xs py-1.5')} />
            ))}
            <button onClick={() => mudar(() => setGatilhos([...gatilhos, { tipo: 'palavra_chave', valor: '' }]))} className="text-[11px] text-primary-300 flex items-center gap-1"><Plus size={12} /> Gatilho</button>
          </div>}

          {visao === 'lista' ? (
            <div className="absolute inset-0">
              <div className="flex items-center gap-1 p-2 border-b border-white/10 overflow-x-auto no-scrollbar">
                <button onClick={() => setTelaCheia(v => !v)} className="h-8 px-2.5 rounded-lg bg-white/5 border border-white/10 text-white/70 text-xs font-bold flex items-center gap-1 shrink-0">{telaCheia ? <Minimize2 size={13} /> : <Maximize2 size={13} />} {telaCheia ? 'Sair' : 'Tela cheia'}</button>
                <button onClick={() => setJsonAberto(true)} className="h-8 px-2.5 rounded-lg bg-white/5 border border-white/10 text-white/70 text-xs font-bold flex items-center gap-1 shrink-0"><Code2 size={13} /> Código</button>
                <button onClick={() => baixarJson(nome, jsonDoBot({ nome, ativo, gatilhos, inicio, passos }))} className="h-8 px-2.5 rounded-lg bg-white/5 border border-white/10 text-white/70 text-xs font-bold flex items-center gap-1 shrink-0"><Download size={13} /> Exportar</button>
                <button onClick={() => setPreviaAberta(true)} className="h-8 px-2.5 rounded-lg bg-white/5 border border-white/10 text-white/80 text-xs font-bold flex items-center gap-1 shrink-0"><Play size={13} /> Pré-visualizar</button>
              </div>
              <div className="absolute inset-x-0 bottom-0 top-[49px]">
                <ListaDoBot passos={passos} inicio={inicio} selecionado={selecionado} onSelecionar={setSelecionado}
                  onAdicionar={origem => setMenu({ x: window.innerWidth / 2 - 112, y: Math.max(80, window.innerHeight / 2 - 190), origem, aoLado: true } as any)} />
              </div>
            </div>
          ) : (
          <MaisContexto.Provider value={(origem, x, y) => setMenu({ x, y, origem, aoLado: true } as any)}>
          <ReactFlow
            nodes={nos}
            edges={setas}
            nodeTypes={tiposNo}
            edgeTypes={tiposFio}
            edgesReconnectable
            onReconnect={aoReligar}
            onEdgeClick={aoClicarFio}
            onNodesChange={onNodesChange}
            onNodeDragStop={() => setAlterado(true)}
            onConnect={onConnect}
            onConnectStart={(_, p) => { origemConexao.current = p.nodeId ? { no: p.nodeId, saida: p.handleId || 'proximo' } : null; }}
            onConnectEnd={(evento, estado: any) => {
              if (estado?.isValid || !origemConexao.current) return;
              const e = 'changedTouches' in evento ? evento.changedTouches[0] : (evento as MouseEvent);
              setMenu({ x: e.clientX, y: e.clientY, origem: origemConexao.current });
            }}
            onEdgesDelete={onEdgesDelete}
            onNodeClick={(_, n) => setSelecionado(n.id === INICIO_ID ? null : n.id)}
            onPaneClick={() => { setSelecionado(null); setFocoFio(null); }}
            deleteKeyCode={['Delete', 'Backspace']}
            fitView
            minZoom={0.2}
          >
            <Background gap={24} color="#ffffff14" />
            {!celular && <MiniMap pannable zoomable position="bottom-left" style={{ background: '#0f172a', width: 160, height: 100 }} maskColor="rgba(2,6,23,0.55)" nodeColor="#334155" nodeStrokeColor="#64748b" />}
            <Panel position={celular ? 'bottom-center' : 'top-right'} style={celular ? { marginBottom: 'calc(15px + env(safe-area-inset-bottom))' } : undefined}>
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-900/95 border border-white/10 shadow-xl" onClick={e => e.stopPropagation()}>
                {[
                  { t: telaCheia ? 'Sair da tela cheia' : 'Tela cheia (navegador)', i: telaCheia ? Minimize2 : Maximize2, f: () => setTelaCheia(v => !v) },
                  { t: 'Aproximar', i: Plus, f: () => zoomIn({ duration: 200 }) },
                  { t: 'Afastar', i: Minus, f: () => zoomOut({ duration: 200 }) },
                  { t: 'Ajustar à tela', i: Eye, f: ajustarTela },
                  { t: 'Organizar blocos', i: Network, f: () => { mudar(() => setPassos(ps => organizarPassos(ps, inicio))); ajustarTela(); } },
                  { t: 'Ver código (JSON)', i: Code2, f: () => setJsonAberto(true) },
                  { t: 'Exportar', i: Download, f: () => baixarJson(nome, jsonDoBot({ nome, ativo, gatilhos, inicio, passos })) },
                ].map(bt => (
                  <button key={bt.t} onClick={bt.f} title={bt.t} aria-label={bt.t} className="w-8 h-8 rounded-lg text-white/70 hover:text-white hover:bg-white/10 flex items-center justify-center"><bt.i size={15} /></button>
                ))}
                <button onClick={() => setPreviaAberta(true)} className="h-8 px-2.5 rounded-lg bg-white/5 border border-white/10 text-white/80 hover:text-white text-xs font-bold flex items-center gap-1.5"><Play size={13} /> <span className="hidden sm:inline">Pré-visualizar</span></button>
              </div>
            </Panel>
          </ReactFlow>
          </MaisContexto.Provider>
          )}

          {menu && (() => {
            const largura = 256;
            const esquerda = Math.max(8, Math.min(menu.x + 44, window.innerWidth - largura - 8));
            const topo = Math.max(8, Math.min(menu.y - 20, window.innerHeight - 470));
            const corFio = menu.origem ? (coresFio.get(`${menu.origem.no}:${menu.origem.saida}`) || '#94a3b8') : null;
            return (
              <>
                {/* "fio" tracejado saindo do ⊕ até o menu */}
                {menu.origem && esquerda > menu.x && (
                  <div className="fixed z-[59] pointer-events-none" style={{ left: menu.x - 4, top: menu.y + 8, width: esquerda - menu.x + 4, borderTop: `2px dashed ${corFio}` }} />
                )}
                <div className="fixed z-[60] rounded-xl bg-slate-900 border border-white/15 shadow-2xl p-1.5 max-h-[80dvh] overflow-y-auto" style={{ left: esquerda, top: topo, width: largura }} onClick={e => e.stopPropagation()}>
                  <p className="text-[11px] text-white/50 px-2 py-1">Adicionar próximo passo</p>
                  {GRUPOS_MENU.map(g => (
                    <div key={g.titulo}>
                      <p className="text-[10px] uppercase tracking-wider text-white/30 px-2 pt-2 pb-0.5">{g.titulo}</p>
                      {g.tipos.map(({ tipo, dica }) => (
                        <button key={tipo} onClick={() => adicionar(tipo)} className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-white/5 flex items-center gap-2.5">
                          <IconePasso tipo={tipo} cor={INFO_PASSO[tipo].cor} />
                          <span className="min-w-0">
                            <span className="block text-xs text-white">{INFO_PASSO[tipo].nome}</span>
                            <span className="block text-[10px] text-white/40 truncate">{dica}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  ))}
                  {menu.origem && passos.length > 0 && <IrParaPasso numeroPorId={numeroPorId} origem={menu.origem} onIr={id => { ligar(menu.origem!, id); setMenu(null); }} />}
                </div>
              </>
            );
          })()}
        </div>

        {passoSel && (
          <div className="fixed inset-x-0 bottom-0 z-50 max-h-[62dvh] rounded-t-2xl border-t md:static md:z-auto md:max-h-none md:rounded-none md:border-t-0 md:w-80 shrink-0 md:border-l border-white/10 bg-slate-900 md:bg-slate-900/80 p-4 pt-2 md:pt-4 pb-area-segura md:pb-4 overflow-y-auto space-y-4 shadow-2xl md:shadow-none">
            <div className="w-10 h-1 rounded-full bg-white/20 mx-auto md:hidden" />
            <div className="flex items-center justify-between">
              <Badge variant="outline" className="text-[10px]">{INFO_PASSO[passoSel.tipo].nome}</Badge>
              <div className="flex gap-1">
                <button onClick={() => mudar(() => { setPassos(ps => ps.filter(p => p.id !== passoSel.id).map(p => ({ ...p, saidas: Object.fromEntries(Object.entries(p.saidas).map(([k, v]) => [k, v === passoSel.id ? null : v])) }))); if (inicio === passoSel.id) setInicio(null); setSelecionado(null); })}
                  className="p-1.5 text-white/40 hover:text-rose-400" title="Excluir passo"><Trash2 size={14} /></button>
                <button onClick={() => setSelecionado(null)} className="p-1.5 text-white/40 hover:text-white" aria-label="Fechar"><X size={14} /></button>
              </div>
            </div>
            <p className="text-[11px] text-white/40">{INFO_PASSO[passoSel.tipo].descricao}</p>
            <Formulario passo={passoSel} bots={bots.filter(b => b.id !== botId)} etapas={etapas}
              onChange={novo => mudar(() => setPassos(ps => ps.map(p => p.id === novo.id ? novo : p)))} />
            {saidasDoPasso(passoSel).length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-white/10">
                <p className={labelCls}>Próximo passo</p>
                {saidasDoPasso(passoSel).map(sd => {
                  const alvo = passos.find(p => p.id === passoSel.saidas[sd.chave]);
                  return (
                    <div key={sd.chave} className="flex items-center gap-2 text-xs">
                      <span className="text-white/50 truncate flex-1">{sd.rotulo || 'Próximo'}</span>
                      {alvo ? (
                        <button onClick={() => { setSelecionado(alvo.id); fitView({ nodes: [{ id: alvo.id }], maxZoom: 1, padding: 0.8, duration: 400 }); }} className="px-2 py-1 rounded-lg bg-white/5 border border-white/10 text-white/80 truncate max-w-[60%]">→ {numeroPorId.get(alvo.id)} · {INFO_PASSO[alvo.tipo].nome}</button>
                      ) : (
                        <button onClick={() => adicionarProximo(sd.chave)} className="px-2 py-1 rounded-lg border border-dashed border-white/20 text-primary-300 flex items-center gap-1"><Plus size={12} /> Adicionar</button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
      {jsonAberto && <JanelaJson dados={jsonDoBot({ nome, ativo, gatilhos, inicio, passos })} nome={nome} onFechar={() => setJsonAberto(false)} />}
      {previaAberta && <PreviaBot passos={passos} inicio={inicio} nomeBot={nome} onFechar={() => setPreviaAberta(false)} />}
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(conteudo, document.body) : conteudo;
};

export const BotEditor = (props: { bot: Bot; bots: Bot[]; onVoltar: (salvou: boolean) => void }) => (
  <ReactFlowProvider><EditorInterno {...props} /></ReactFlowProvider>
);
