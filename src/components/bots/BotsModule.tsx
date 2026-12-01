// Integrações → Bots: lista de bots (Salesbots) e do Agente de IA, criar, importar do Kommo e editar.
import React, { useEffect, useRef, useState } from 'react';
import { Plus, Upload, Workflow, Sparkles, Trash2, Copy, RefreshCw } from 'lucide-react';
import { GlassCard, Button, Badge, Modal } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import { Bot, listarBots, salvarBot, excluirBot, sessoesAtivasPorBot, MODELOS } from '../../lib/bots';
import { importarKommo } from '../../lib/importarKommo';
import { preencherMidiasGuardadas } from '../../lib/bots';
import { ehExportacaoDoCrm } from './BotFerramentas';
import { BotEditor } from './BotEditor';
import { Toggle } from '../robozinho/ui';
import { useAgente } from '../robozinho/useAgente';

const NOME_GATILHO: Record<string, string> = { nova_conversa: 'Qualquer nova conversa', palavra_chave: 'Palavra-chave', manual: 'Manual' };

const VAZIO: Bot = { id: '', nome: 'Novo bot', ativo: false, gatilhos: [{ tipo: 'manual' }], inicio: null, passos: [], lancados: 0, concluidos: 0 };

export const BotsModule = ({ onAbrirAgente }: { onAbrirAgente: () => void }) => {
  const [bots, setBots] = useState<Bot[]>([]);
  const [sessoes, setSessoes] = useState<Record<string, number>>({});
  const [carregando, setCarregando] = useState(true);
  const [editando, setEditando] = useState<Bot | null>(null);
  const [criar, setCriar] = useState<'tipo' | 'modelos' | null>(null);
  const importar = useRef<HTMLInputElement>(null);
  const { agente } = useAgente();

  const carregar = async () => {
    try {
      const [lista, ses] = await Promise.all([listarBots(), sessoesAtivasPorBot()]);
      setBots(lista);
      setSessoes(ses);
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível carregar os bots.');
    } finally {
      setCarregando(false);
    }
  };
  useEffect(() => { carregar(); }, []);

  const alternar = async (b: Bot, ativo: boolean) => {
    if (ativo && !b.inicio) { showAlert('Abra o bot e ligue o "Iniciar robô" a um passo antes de ativar.'); return; }
    setBots(bs => bs.map(x => x.id === b.id ? { ...x, ativo } : x));
    try { await salvarBot({ ...b, ativo }); } catch { showAlert('Não foi possível salvar.'); carregar(); }
  };

  const duplicar = async (b: Bot) => {
    await salvarBot({ ...b, id: undefined, nome: `${b.nome} (cópia)`, ativo: false });
    carregar();
  };

  const excluir = async (b: Bot) => {
    if (!(await showConfirm(`Excluir o bot "${b.nome}"? As conversas que estiverem nele param.`))) return;
    await excluirBot(b.id);
    carregar();
  };

  const lerArquivo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const json = JSON.parse(await f.text());
      // Arquivo exportado pelo próprio CRM: entra igualzinho (desligado). Senão, é JSON do Kommo.
      if (ehExportacaoDoCrm(json)) {
        setEditando({ ...VAZIO, nome: json.nome || 'Bot importado', gatilhos: json.gatilhos || [], inicio: json.inicio || null, passos: json.passos, ativo: false });
        return;
      }
      const { avisos, ...bot } = importarKommo(json);
      // Fotos/áudios já enviados antes (mesmo ID do Kommo) voltam sozinhos.
      const { passos, preenchidas } = await preencherMidiasGuardadas(bot.passos).catch(() => ({ passos: bot.passos, preenchidas: 0 }));
      setEditando({ ...VAZIO, ...bot, passos });
      const pendentes = passos.filter(p => p.dados?.midiaPendente).length;
      const avisosFinais = [
        ...avisos.filter(a => !/reenviar/.test(a)),
        ...(preenchidas ? [`${preenchidas} foto(s)/áudio(s) já preenchidos com os arquivos enviados antes.`] : []),
        ...(pendentes ? [`${pendentes} passo(s) com mídia para enviar (marcados com ⚠).`] : []),
      ];
      if (avisosFinais.length) showAlert(`Importado. Confira antes de ativar:\n\n• ${avisosFinais.slice(0, 8).join('\n• ')}${avisosFinais.length > 8 ? `\n• e mais ${avisosFinais.length - 8}` : ''}`);
    } catch (err: any) {
      showAlert(err?.message || 'Não consegui ler esse arquivo.');
    }
  };

  if (editando) {
    return <BotEditor bot={editando} bots={bots} onVoltar={salvou => { setEditando(null); if (salvou) carregar(); }} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black uppercase text-white tracking-widest">Bots</h3>
          <p className="text-[11px] text-white/40">Crie fluxos automáticos para o WhatsApp. Comece do zero, use um modelo ou importe um bot de um arquivo.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" icon={Upload} onClick={() => importar.current?.click()}>Importar bot</Button>
          <Button icon={Plus} onClick={() => setCriar('tipo')}>Criar bot</Button>
          <input ref={importar} type="file" accept=".json,application/json" className="hidden" onChange={lerArquivo} />
        </div>
      </div>

      <GlassCard className="p-0 overflow-hidden border border-white/10">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase tracking-widest text-white/40 border-b border-white/10">
              <tr>
                <th className="text-left px-4 py-3">Nome</th>
                <th className="text-left px-4 py-3">Gatilhos</th>
                <th className="text-right px-4 py-3">Taxa de conclusão</th>
                <th className="text-right px-4 py-3">Total lançado</th>
                <th className="text-right px-4 py-3">Sessões ativas</th>
                <th className="text-center px-4 py-3">Ativo</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-white/5">
                <td className="px-4 py-3">
                  <button onClick={onAbrirAgente} className="text-primary-300 hover:text-primary-200 font-bold flex items-center gap-1.5"><Sparkles size={13} /> Agente de IA (Robozinho)</button>
                </td>
                <td className="px-4 py-3"><Badge variant="outline" className="text-[9px]">Conversas em modo Agente</Badge></td>
                <td className="px-4 py-3 text-right text-white/40" colSpan={3}>Configurado na aba Robozinho Rafa</td>
                <td className="px-4 py-3 text-center"><Badge variant={agente.respostaAutomatica.ativa ? 'success' : 'outline'} className="text-[9px]">{agente.respostaAutomatica.ativa ? 'Ligado' : 'Desligado'}</Badge></td>
                <td />
              </tr>
              {carregando ? (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-white/40"><RefreshCw size={16} className="animate-spin inline" /></td></tr>
              ) : bots.length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-white/40">Nenhum bot ainda. Clique em Criar bot.</td></tr>
              ) : bots.map(b => (
                <tr key={b.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                  <td className="px-4 py-3"><button onClick={() => setEditando(b)} className="text-primary-300 hover:text-primary-200 font-bold flex items-center gap-1.5"><Workflow size={13} /> {b.nome}</button></td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {b.gatilhos.map((g, i) => <Badge key={i} variant="outline" className="text-[9px]">{NOME_GATILHO[g.tipo]}{g.valor ? `: ${g.valor}` : ''}</Badge>)}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right text-white">{b.lancados ? `${Math.round((b.concluidos / b.lancados) * 100)}%` : '—'}</td>
                  <td className="px-4 py-3 text-right text-white">{b.lancados}</td>
                  <td className="px-4 py-3 text-right text-white">{sessoes[b.id] || 0}</td>
                  <td className="px-4 py-3 text-center"><div className="inline-flex"><Toggle ligado={b.ativo} onChange={v => alternar(b, v)} /></div></td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <button onClick={() => duplicar(b)} className="p-1.5 text-white/40 hover:text-white" title="Duplicar"><Copy size={13} /></button>
                    <button onClick={() => excluir(b)} className="p-1.5 text-white/40 hover:text-rose-400" title="Excluir"><Trash2 size={13} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </GlassCard>

      {criar === 'tipo' && (
        <Modal isOpen onClose={() => setCriar(null)} title="Criar bot ou agente de IA">
          <div className="space-y-3 pt-2">
            <button onClick={() => setCriar('modelos')} className="w-full text-left p-4 rounded-2xl border border-white/10 hover:border-white/30 bg-white/5">
              <p className="text-sm font-bold text-white flex items-center gap-2"><Workflow size={16} /> Salesbot</p>
              <p className="text-[11px] text-white/50 mt-1">Automatiza a conversa com base em um cenário definido. Ideal para diálogos simples e previsíveis.</p>
            </button>
            <button onClick={() => { setCriar(null); onAbrirAgente(); }} className="w-full text-left p-4 rounded-2xl border border-primary-500/50 hover:border-primary-500 bg-primary-500/5">
              <p className="text-sm font-bold text-white flex items-center gap-2"><Sparkles size={16} className="text-primary-400" /> Agente de IA <Badge variant="primary" className="text-[9px]">Recomendado</Badge></p>
              <p className="text-[11px] text-white/50 mt-1">Entende o que o cliente quer, conduz a pré-venda e responde com o conhecimento do Robozinho. Ideal para conversas livres.</p>
            </button>
          </div>
        </Modal>
      )}

      {criar === 'modelos' && (
        <Modal isOpen onClose={() => setCriar(null)} title="Criar um bot" size="lg">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <button onClick={() => { setCriar(null); setEditando({ ...VAZIO }); }} className="p-4 rounded-2xl border border-primary-500/60 bg-primary-500/10 text-left">
              <p className="text-sm font-bold text-white flex items-center gap-2"><Plus size={16} /> Começar do zero</p>
              <p className="text-[11px] text-white/50 mt-1">Fluxo vazio.</p>
            </button>
            {MODELOS.map(m => (
              <button key={m.id} onClick={() => { setCriar(null); setEditando({ ...VAZIO, ...m.montar() }); }} className="rounded-2xl border border-white/10 hover:border-white/30 overflow-hidden text-left">
                <div className="h-16" style={{ background: m.cor }} />
                <div className="p-3">
                  <p className="text-sm font-bold text-white">{m.nome}</p>
                  <p className="text-[11px] text-white/50">{m.descricao}</p>
                </div>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
};

