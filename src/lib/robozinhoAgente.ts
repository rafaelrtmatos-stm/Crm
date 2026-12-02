import { normalizarTelefoneBR } from './phone';
// Configuração do "agente" do Robozinho Rafa: instruções, ações e resposta automática.
//
// Fica salva dentro de robozinho_config.whatsapp_qr_integration.agente (mesmo JSON que já guarda os
// blocos de memória e os scripts — ver robozinhoMemoryStorage.ts), sempre com MERGE pra nunca apagar
// as outras chaves. O servidor (api/_lib/agente.js) lê exatamente essa mesma estrutura.
//
// TUDO nasce DESLIGADO: enquanto `respostaAutomatica.ativa` for false o robô nunca envia nada sozinho.

import { supabase } from '../supabase';

const COMPANY_ID = 'rafa-arts';

export type DiaSemana = 'dom' | 'seg' | 'ter' | 'qua' | 'qui' | 'sex' | 'sab';
export const DIAS_SEMANA: { id: DiaSemana; label: string }[] = [
  { id: 'seg', label: 'Segunda' }, { id: 'ter', label: 'Terça' }, { id: 'qua', label: 'Quarta' },
  { id: 'qui', label: 'Quinta' }, { id: 'sex', label: 'Sexta' }, { id: 'sab', label: 'Sábado' }, { id: 'dom', label: 'Domingo' },
];
// Ordem do Date.getDay() (0 = domingo).
const DIA_POR_INDICE: DiaSemana[] = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

export interface Periodo { de: string; ate: string }

export interface TipoAgendamento {
  id: string;
  nome: string;
  duracaoMin: number;
  presencial: boolean;
  pedir: string[]; // ex: ['Nome', 'Telefone']
}

// Modo de cada conversa (igual ao seletor do WhatsApp Business):
//   manual    = Minha resposta (sem IA)
//   sugestoes = A IA sugere, você envia (botão "Sugerir resposta")
//   agente    = A IA escreve e envia sozinha (só vale com a resposta automática ligada)
export type ModoConversa = 'manual' | 'sugestoes' | 'agente';
export const MODOS_CONVERSA: { id: ModoConversa; titulo: string; descricao: string }[] = [
  { id: 'manual', titulo: 'Minha resposta', descricao: 'Sem assistência da IA' },
  { id: 'sugestoes', titulo: 'Sugestões', descricao: 'A IA sugere, você envia' },
  { id: 'agente', titulo: 'Agente de IA', descricao: 'A IA escreve e envia mensagens para você' },
];

export type TamanhoSugestao = 'curta' | 'media' | 'longa';
export type TomSugestao = 'informal' | 'equilibrado' | 'formal';
export type AcaoSugestao = 'followup' | 'quote' | 'thanks' | 'general';
// Texto padrão de cada botão de sugestão (o mesmo do servidor, api/ai.js) -- aparece como exemplo na aba Sugestões.
export const INSTRUCOES_ACAO_PADRAO: Record<AcaoSugestao, string> = {
  followup: 'Retome o contato de forma atenciosa. Pergunte se o cliente pôde avaliar o orçamento ou se ficou alguma dúvida. Ofereça ajustar tamanho/quantidade ou confirmar o pedido com sinal de 50%.',
  quote: 'Apresente os valores e o que está incluso com clareza. Lembre a entrada de 50% via PIX para começar a produção e convide o cliente a confirmar ou mandar a arte/medidas.',
  thanks: 'Agradeça pela confiança, pergunte se ficou satisfeito com o resultado e se coloque à disposição para os próximos pedidos.',
  general: 'Responda direto à última mensagem do cliente, com informações objetivas (prazo, arte, acabamento, localização ou pagamento).',
};

export interface AgenteConfig {
  instrucoes: {
    usarEmojis: boolean;
    compartilharPrecos: boolean;
    acompanhamento23h: boolean;
    // Antes de responder, consulta o que a loja respondeu recentemente sobre o mesmo assunto em outras conversas.
    consultarRespostasRecentes: boolean;
  };
  // Aba Sugestões: como as sugestões do chat são escritas.
  sugestoes: {
    tamanho: TamanhoSugestao;
    quantidade: 1 | 2 | 3;
    tom: TomSugestao;
    // Texto de cada botão (Follow-up, Orçamento, Agradecer, Geral). Vazio = usa o padrão.
    instrucoesAcao: Partial<Record<AcaoSugestao, string>>;
  };
  acoes: {
    pedirInformacoes: { ativo: boolean; quando: string; campos: string[] };
    agendamentos: { ativo: boolean; tipos: TipoAgendamento[] };
    pedidosEstoque: { ativo: boolean };
    pagamento: { ativo: boolean };
  };
  respostaAutomatica: {
    ativa: boolean;
    // Modo das conversas que ainda não tiveram o modo escolhido no chat.
    modoPadrao: ModoConversa;
    publico: { contatos: boolean; anuncios: boolean; outros: boolean };
    nuncaResponder: string[]; // telefones (só dígitos)
    horario: { modo: 'sempre' | 'selecionados'; dias: Record<DiaSemana, Periodo[]>; fechadoHoje: string | null };
    // Mensagens fixas (antes da IA). Variáveis: {saudacao} {volta} {horario}
    mensagens: { boasVindas: string; foraDoHorario: string };
    // Depois que um atendente responde a conversa, o robô fica quieto por esse tempo.
    pausaAposAtendenteHoras: number;
  };
}

export const DEFAULT_AGENTE: AgenteConfig = {
  instrucoes: { usarEmojis: true, compartilharPrecos: true, acompanhamento23h: false, consultarRespostasRecentes: true },
  sugestoes: { tamanho: 'curta', quantidade: 3, tom: 'equilibrado', instrucoesAcao: {} },
  acoes: {
    pedirInformacoes: { ativo: false, quando: 'Quando o cliente está pronto para fazer o pedido', campos: ['Nome', 'Serviço', 'Medidas', 'Quantidade'] },
    agendamentos: { ativo: false, tipos: [] },
    pedidosEstoque: { ativo: false },
    pagamento: { ativo: false },
  },
  respostaAutomatica: {
    ativa: false,
    modoPadrao: 'sugestoes',
    publico: { contatos: true, anuncios: true, outros: true },
    nuncaResponder: [],
    horario: {
      modo: 'selecionados',
      dias: {
        seg: [{ de: '08:30', ate: '12:00' }, { de: '14:00', ate: '18:30' }],
        ter: [{ de: '08:30', ate: '12:00' }, { de: '14:00', ate: '18:30' }],
        qua: [{ de: '08:30', ate: '12:00' }, { de: '14:00', ate: '18:30' }],
        qui: [{ de: '08:30', ate: '12:00' }, { de: '14:00', ate: '18:30' }],
        sex: [{ de: '08:30', ate: '12:00' }, { de: '14:00', ate: '18:30' }],
        sab: [{ de: '08:30', ate: '12:00' }],
        dom: [],
      },
      fechadoHoje: null,
    },
    mensagens: {
      boasVindas: 'Olá! {saudacao}. Seja bem-vindo ao atendimento Rafa Arts Graphics! 🎨✨',
      foraDoHorario: 'Olá! {saudacao}. Seja bem-vindo ao atendimento Rafa Arts Graphics! 🎨✨\nNo momento estamos fechados e voltamos {volta}. Pode deixar aqui o que você precisa (se tiver foto ou medida, melhor ainda) que respondemos assim que abrirmos.\n\n{horario}',
    },
    pausaAposAtendenteHoras: 12,
  },
};

// Junta o salvo com o padrão, campo a campo (config antiga sem um campo novo continua funcionando).
export function mesclarAgente(salvo: any): AgenteConfig {
  const s = salvo && typeof salvo === 'object' ? salvo : {};
  const d = DEFAULT_AGENTE;
  const ra = s.respostaAutomatica || {};
  return {
    instrucoes: { ...d.instrucoes, ...(s.instrucoes || {}) },
    sugestoes: {
      ...d.sugestoes,
      ...(s.sugestoes || {}),
      instrucoesAcao: { ...((s.sugestoes && s.sugestoes.instrucoesAcao) || {}) },
    },
    acoes: {
      pedirInformacoes: { ...d.acoes.pedirInformacoes, ...(s.acoes?.pedirInformacoes || {}) },
      agendamentos: { ...d.acoes.agendamentos, ...(s.acoes?.agendamentos || {}) },
      pedidosEstoque: { ...d.acoes.pedidosEstoque, ...(s.acoes?.pedidosEstoque || {}) },
      pagamento: { ...d.acoes.pagamento, ...(s.acoes?.pagamento || {}) },
    },
    respostaAutomatica: {
      ...d.respostaAutomatica,
      ...ra,
      publico: { ...d.respostaAutomatica.publico, ...(ra.publico || {}) },
      nuncaResponder: Array.isArray(ra.nuncaResponder) ? ra.nuncaResponder : [],
      horario: {
        ...d.respostaAutomatica.horario,
        ...(ra.horario || {}),
        dias: { ...d.respostaAutomatica.horario.dias, ...(ra.horario?.dias || {}) },
      },
      mensagens: { ...d.respostaAutomatica.mensagens, ...(ra.mensagens || {}) },
    },
  };
}

export async function carregarAgente(): Promise<AgenteConfig> {
  const { data } = await supabase.from('robozinho_config').select('whatsapp_qr_integration').eq('company_id', COMPANY_ID).maybeSingle();
  return mesclarAgente(data?.whatsapp_qr_integration?.agente);
}

// Lê o JSON atual e troca só a chave `agente` (não pisa em memory_blocks/scripts salvos por outra tela).
export async function salvarAgente(agente: AgenteConfig): Promise<void> {
  const { data: curr, error: erroLeitura } = await supabase.from('robozinho_config').select('whatsapp_qr_integration').eq('company_id', COMPANY_ID).maybeSingle();
  if (erroLeitura) throw erroLeitura;
  const atual = curr?.whatsapp_qr_integration || {};
  const { error } = await supabase.from('robozinho_config').upsert({
    company_id: COMPANY_ID,
    whatsapp_qr_integration: { ...atual, agente },
    updated_at: new Date().toISOString(),
  }, { onConflict: 'company_id' });
  if (error) throw error;
}

// ---------- Horário (mesma regra do servidor, em api/_lib/agente.js) ----------

const minutos = (hhmm: string) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
// "00:00" como fim significa meia-noite (fim do dia).
const fimEmMinutos = (hhmm: string) => (minutos(hhmm) === 0 ? 1440 : minutos(hhmm));

export function dataChave(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function estaAberto(h: AgenteConfig['respostaAutomatica']['horario'], agora: Date): boolean {
  if (h.modo === 'sempre') return true;
  if (h.fechadoHoje && h.fechadoHoje === dataChave(agora)) return false;
  const dia = DIA_POR_INDICE[agora.getDay()];
  const m = agora.getHours() * 60 + agora.getMinutes();
  return (h.dias[dia] || []).some(p => m >= minutos(p.de) && m < fimEmMinutos(p.ate));
}

const fmtHora = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h}h${m ? String(m).padStart(2, '0') : ''}`;
};
const NOME_DIA: Record<DiaSemana, string> = { dom: 'domingo', seg: 'segunda-feira', ter: 'terça-feira', qua: 'quarta-feira', qui: 'quinta-feira', sex: 'sexta-feira', sab: 'sábado' };

// Texto pra {volta}: "às 14h", "amanhã às 8h30", "segunda-feira às 8h30".
export function quandoVolta(h: AgenteConfig['respostaAutomatica']['horario'], agora: Date): string {
  const m = agora.getHours() * 60 + agora.getMinutes();
  const hoje = DIA_POR_INDICE[agora.getDay()];
  const fechadoHoje = h.fechadoHoje === dataChave(agora);
  if (!fechadoHoje) {
    const prox = (h.dias[hoje] || []).find(p => minutos(p.de) > m);
    if (prox) return `às ${fmtHora(prox.de)}`;
  }
  for (let i = 1; i <= 7; i++) {
    const dia = DIA_POR_INDICE[(agora.getDay() + i) % 7];
    const p = (h.dias[dia] || [])[0];
    if (p) return `${i === 1 ? 'amanhã' : NOME_DIA[dia]} às ${fmtHora(p.de)}`;
  }
  return 'em breve';
}

export function saudacao(agora: Date): string {
  const h = agora.getHours();
  return h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

export function textoHorario(h: AgenteConfig['respostaAutomatica']['horario']): string {
  const fmt = (ps: Periodo[]) => ps.length ? ps.map(p => `${fmtHora(p.de)} às ${fmtHora(p.ate)}`).join(' | ') : 'fechado';
  const linhas = DIAS_SEMANA
    .filter(({ id }) => (h.dias[id] || []).length > 0)
    .map(({ id, label }) => `${label}: ${fmt(h.dias[id] || [])}`);
  return `Nosso horário:\n${linhas.join('\n')}`;
}

export function preencherVariaveis(texto: string, h: AgenteConfig['respostaAutomatica']['horario'], agora: Date): string {
  return texto
    .replace(/\{saudacao\}/g, saudacao(agora))
    .replace(/\{volta\}/g, quandoVolta(h, agora))
    .replace(/\{horario\}/g, textoHorario(h));
}

// ---------- Conhecimento extra (tabela robozinho_knowledge) ----------
// tipo 'exemplo' = pergunta (titulo) + resposta (conteudo)
// tipo 'regra'   = instrução com título
// tipo 'arquivo' = texto lido de um PDF ou link (campos.url / campos.nomeArquivo)
// tipo 'empresa' com campos.origem = 'auto_aprendizado' = aprendido sozinho pelo robô
// tipo 'agendamento' = pedido de agendamento feito pela IA (campos: tipo, inicio, nome, telefone, status)
// tipo 'agente_estado' = estado de uma conversa (titulo = telefone; campos: modo, boasVindasEm, ultimoHumanoEm...)

export type TipoConhecimento = 'exemplo' | 'regra' | 'arquivo' | 'empresa' | 'agendamento' | 'agente_estado' | 'ensinado';

export interface ItemConhecimento {
  id: string;
  tipo: TipoConhecimento;
  titulo: string;
  conteudo: string;
  campos: Record<string, any>;
  createdAt: string;
}

const mapItem = (r: any): ItemConhecimento => ({
  id: r.id, tipo: r.tipo, titulo: r.titulo || '', conteudo: r.conteudo || '', campos: r.campos || {}, createdAt: r.created_at,
});

export async function listarConhecimento(tipos: TipoConhecimento[]): Promise<ItemConhecimento[]> {
  const { data, error } = await supabase.from('robozinho_knowledge').select('*')
    .eq('company_id', COMPANY_ID).in('tipo', tipos).order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []).map(mapItem);
}

/** Cria ou atualiza um item. Devolve o id. */
export async function salvarConhecimento(item: { id?: string; tipo: TipoConhecimento; titulo: string; conteudo: string; campos?: Record<string, any> }, autor?: string): Promise<string | undefined> {
  const payload: any = {
    company_id: COMPANY_ID, tipo: item.tipo, titulo: item.titulo.trim() || null, conteudo: item.conteudo.trim(),
    campos: item.campos || {}, status: 'approved', updated_at: new Date().toISOString(),
  };
  if (item.id) {
    // Editar sem mandar `campos` mantém os que já existem (histórico do Ensinar, origem do exemplo...).
    if (item.campos === undefined) delete payload.campos;
    const { error } = await supabase.from('robozinho_knowledge').update(payload).eq('id', item.id);
    if (error) throw error;
    return item.id;
  }
  const { data, error } = await supabase.from('robozinho_knowledge').insert({ ...payload, created_by_name: autor || 'Sistema' }).select('id').single();
  if (error) throw error;
  return (data as any)?.id;
}

export async function excluirConhecimento(id: string): Promise<void> {
  const { error } = await supabase.from('robozinho_knowledge').delete().eq('id', id);
  if (error) throw error;
}

export function assinarConhecimento(onChange: () => void): () => void {
  const canal = supabase.channel(`robozinho-knowledge-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'robozinho_knowledge', filter: `company_id=eq.${COMPANY_ID}` }, onChange)
    .subscribe();
  return () => { supabase.removeChannel(canal); };
}

// ---------- Modo de cada conversa ----------

export const telefoneChave = (phone: string) => String(phone || '').replace(/\D/g, '');

// O servidor guarda o estado pelo número no formato do WhatsApp (55 + DDD + 9 + número).
// Lead salvo sem o 55 (ou sem o 9) gravava o modo numa chave que o servidor nunca lia.
const chaveDoEstado = (phone: string) => { const d = telefoneChave(phone); return d.length >= 10 && d.length <= 13 ? normalizarTelefoneBR(d) : d; };

export async function lerModoConversa(phone: string): Promise<ModoConversa | null> {
  const chave = chaveDoEstado(phone);
  if (!chave) return null;
  const { data } = await supabase.from('robozinho_knowledge').select('campos')
    .eq('company_id', COMPANY_ID).eq('tipo', 'agente_estado').eq('titulo', chave)
    .order('updated_at', { ascending: false }).limit(1);
  const modo = data?.[0]?.campos?.modo;
  return modo === 'manual' || modo === 'sugestoes' || modo === 'agente' ? modo : null;
}

export async function salvarModoConversa(phone: string, modo: ModoConversa): Promise<void> {
  const chave = chaveDoEstado(phone);
  if (!chave) return;
  const { data } = await supabase.from('robozinho_knowledge').select('id, campos')
    .eq('company_id', COMPANY_ID).eq('tipo', 'agente_estado').eq('titulo', chave)
    .order('updated_at', { ascending: false }).limit(1);
  const atual = data?.[0];
  const agora = new Date().toISOString();
  const { error } = atual
    // Escolheu "Agente de IA" agora: ele assume já (tira a pausa de "atendente respondeu há pouco").
    ? await supabase.from('robozinho_knowledge').update({ campos: { ...(atual.campos || {}), modo, ...(modo === 'agente' ? { ultimoHumanoEm: null } : {}) }, updated_at: agora }).eq('id', atual.id)
    : await supabase.from('robozinho_knowledge').insert({ company_id: COMPANY_ID, tipo: 'agente_estado', titulo: chave, conteudo: '', campos: { modo }, status: 'approved', updated_at: agora, created_by_name: 'Robozinho (modo da conversa)' });
  if (error) throw error;
}
