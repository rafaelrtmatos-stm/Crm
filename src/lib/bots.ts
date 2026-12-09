// Bots (Salesbots) do CRM — fluxos montados no editor visual (Integrações → Bots).
// Ficam em robozinho_knowledge (tipo 'bot'; titulo = nome; campos = fluxo). O servidor que executa
// é api/_lib/bots.js e usa exatamente esta estrutura.

import { supabase } from '../supabase';

const COMPANY_ID = 'rafa-arts';

export type TipoPasso = 'mensagem' | 'reacao' | 'pausa' | 'condicao_ia' | 'condicao' | 'validacao' | 'acao' | 'iniciar_bot' | 'fim';

export interface Midia { tipo: 'imagem' | 'audio' | 'video' | 'arquivo'; url: string; nome?: string }

export interface Passo {
  id: string;
  tipo: TipoPasso;
  x: number;
  y: number;
  dados: Record<string, any>;
  // Saídas nomeadas -> id do próximo passo (ou null). Ex: { proximo }, { resposta, timeout }, { o0, o1, senao }.
  saidas: Record<string, string | null>;
}

export type TipoGatilho = 'nova_conversa' | 'palavra_chave' | 'manual';
export interface Gatilho { tipo: TipoGatilho; valor?: string }

export interface Bot {
  id: string;
  nome: string;
  ativo: boolean;
  gatilhos: Gatilho[];
  inicio: string | null;
  passos: Passo[];
  lancados: number;
  concluidos: number;
  atualizadoEm?: string;
}

export const INFO_PASSO: Record<TipoPasso, { nome: string; cor: string; descricao: string }> = {
  mensagem: { nome: 'Enviar mensagem', cor: '#38bdf8', descricao: 'Texto, imagem, áudio, vídeo ou arquivo' },
  reacao: { nome: 'Reação', cor: '#f43f5e', descricao: 'Reage à última mensagem do cliente' },
  pausa: { nome: 'Pausar', cor: '#a78bfa', descricao: 'Esperar tempo, resposta ou horário' },
  condicao_ia: { nome: 'Condição de IA', cor: '#22d3ee', descricao: 'A IA entende a resposta e escolhe o caminho' },
  condicao: { nome: 'Condição', cor: '#c084fc', descricao: 'Caminho pelo texto da mensagem' },
  validacao: { nome: 'Validação', cor: '#4ade80', descricao: 'Confere se é telefone, e-mail, número...' },
  acao: { nome: 'Ação', cor: '#34d399', descricao: 'Etiqueta, etapa do funil ou fechar conversa' },
  iniciar_bot: { nome: 'Iniciar outro bot', cor: '#2dd4bf', descricao: 'Roda outro bot; com "Próximo" ligado, continua aqui depois' },
  fim: { nome: 'Finalizar', cor: '#94a3b8', descricao: 'Só para, ou para e inicia outro bot' },
};

// Saídas de cada passo, na ordem em que aparecem no bloco.
// Pausa "como no Kommo": várias condições no mesmo bloco; segue pela que acontecer PRIMEIRO.
export type CondicaoPausa = { tipo: 'resposta' } | { tipo: 'tempo'; segundos: number } | { tipo: 'horario'; de: string; ate: string; dias: number[] };
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export function formatarSegundos(seg: number): string {
  const s = Number(seg) || 0;
  if (s % 86400 === 0 && s >= 86400) return `${s / 86400} dia(s)`;
  if (s % 3600 === 0 && s >= 3600) return `${s / 3600} h`;
  if (s % 60 === 0 && s >= 60) return `${s / 60} min`;
  return `${s} s`;
}
export function rotuloCondicao(c: any): string {
  if (c?.tipo === 'resposta') return 'Cliente respondeu';
  if (c?.tipo === 'tempo') return `Passou ${formatarSegundos(c.segundos)}`;
  if (c?.tipo === 'horario') {
    const dias = (c.dias || []).length === 7 || !(c.dias || []).length ? 'todo dia' : (c.dias || []).slice().sort().map((d: number) => DIAS[d]).join(', ');
    return `Horário ${c.de}–${c.ate} (${dias})`;
  }
  return 'Condição';
}

export function saidasDoPasso(p: Passo): { chave: string; rotulo: string }[] {
  const d = p.dados || {};
  switch (p.tipo) {
    case 'pausa':
      if (d.modo === 'condicoes') return (d.condicoes || []).map((c: any, i: number) => ({ chave: `c${i}`, rotulo: rotuloCondicao(c) }));
      if (d.modo === 'resposta') return [{ chave: 'resposta', rotulo: 'Cliente respondeu' }, { chave: 'timeout', rotulo: 'Sem resposta' }];
      if (d.modo === 'horario') return [...(d.faixas || []).map((f: any, i: number) => ({ chave: `f${i}`, rotulo: `${f.de}–${f.ate}` })), { chave: 'senao', rotulo: 'Fora dos horários' }];
      return [{ chave: 'proximo', rotulo: '' }];
    case 'condicao_ia':
      return [...(d.opcoes || []).map((o: any, i: number) => ({ chave: `o${i}`, rotulo: o.descricao?.slice(0, 40) || `Opção ${i + 1}` })), { chave: 'senao', rotulo: 'Nenhuma' }];
    case 'condicao':
      return [...(d.regras || []).map((r: any, i: number) => ({ chave: `r${i}`, rotulo: `${r.operador} "${String(r.valor || '').slice(0, 20)}"` })), { chave: 'senao', rotulo: 'Senão' }];
    case 'validacao':
      return [{ chave: 'ok', rotulo: 'Válido' }, { chave: 'erro', rotulo: 'Inválido' }];
    case 'iniciar_bot':
      // Opcional: ligada, este bot continua por ela quando o outro bot terminar.
      return [{ chave: 'proximo', rotulo: 'Quando o outro bot terminar' }];
    case 'fim':
      return [];
    default:
      return [{ chave: 'proximo', rotulo: '' }];
  }
}

export function novoPasso(tipo: TipoPasso, x: number, y: number): Passo {
  const dadosPadrao: Record<TipoPasso, Record<string, any>> = {
    mensagem: { texto: '' },
    reacao: { emoji: '👍' },
    pausa: { modo: 'tempo', segundos: 5 },
    condicao_ia: { opcoes: [{ descricao: '' }] },
    condicao: { regras: [{ operador: 'contém', valor: '' }] },
    validacao: { formato: 'telefone' },
    acao: { tipo: 'tag_add', valor: '' },
    iniciar_bot: { botId: '' },
    fim: { depois: 'parar' },
  };
  return { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, tipo, x, y, dados: dadosPadrao[tipo], saidas: {} };
}

const mapBot = (r: any): Bot => ({
  id: r.id,
  nome: r.titulo || 'Sem nome',
  ativo: r.campos?.ativo === true,
  gatilhos: Array.isArray(r.campos?.gatilhos) ? r.campos.gatilhos : [],
  inicio: r.campos?.inicio || null,
  passos: Array.isArray(r.campos?.passos) ? r.campos.passos : [],
  lancados: Number(r.campos?.lancados) || 0,
  concluidos: Number(r.campos?.concluidos) || 0,
  atualizadoEm: r.updated_at,
});

export async function listarBots(): Promise<Bot[]> {
  const { data, error } = await supabase.from('robozinho_knowledge').select('id, titulo, campos, updated_at')
    .eq('company_id', COMPANY_ID).eq('tipo', 'bot').order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(mapBot);
}

export async function sessoesAtivasPorBot(): Promise<Record<string, number>> {
  const { data } = await supabase.from('robozinho_knowledge').select('campos').eq('company_id', COMPANY_ID).eq('tipo', 'bot_sessao');
  const contagem: Record<string, number> = {};
  (data || []).forEach((r: any) => { const id = r.campos?.botId; if (id) contagem[id] = (contagem[id] || 0) + 1; });
  return contagem;
}

export async function salvarBot(bot: Omit<Bot, 'id'> & { id?: string }): Promise<string> {
  // Contadores são do servidor: não sobrescreve com o valor que a tela tinha.
  const campos: any = { ativo: bot.ativo, gatilhos: bot.gatilhos, inicio: bot.inicio, passos: bot.passos };
  if (bot.id) {
    const { data: atual } = await supabase.from('robozinho_knowledge').select('campos').eq('id', bot.id).maybeSingle();
    const { error } = await supabase.from('robozinho_knowledge').update({
      titulo: bot.nome.trim() || 'Sem nome',
      campos: { ...(atual?.campos || {}), ...campos },
      updated_at: new Date().toISOString(),
    }).eq('id', bot.id);
    if (error) throw error;
    return bot.id;
  }
  const { data, error } = await supabase.from('robozinho_knowledge').insert({
    company_id: COMPANY_ID, tipo: 'bot', status: 'approved', titulo: bot.nome.trim() || 'Sem nome', conteudo: '',
    campos: { ...campos, lancados: 0, concluidos: 0 }, created_by_name: 'Bots',
  }).select('id').single();
  if (error) throw error;
  return data.id;
}

export async function excluirBot(id: string): Promise<void> {
  const { error } = await supabase.from('robozinho_knowledge').delete().eq('id', id);
  if (error) throw error;
  await supabase.from('robozinho_knowledge').delete().eq('company_id', COMPANY_ID).eq('tipo', 'bot_sessao').eq('campos->>botId', id);
}

export async function enviarMidiaBot(arquivo: File): Promise<Midia> {
  let ext = (arquivo.name.split('.').pop() || 'bin').toLowerCase();
  let contentType = arquivo.type || 'application/octet-stream';
  // .jfif/.jpe/.pjpeg são JPEG: guarda como .jpg/image/jpeg, que é o que o WhatsApp do cliente entende.
  if (['jfif', 'jpe', 'pjpeg'].includes(ext) || contentType === 'image/pjpeg') { ext = 'jpg'; contentType = 'image/jpeg'; }
  const caminho = `bots/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase.storage.from('whatsapp-media').upload(caminho, arquivo, { cacheControl: '31536000', contentType, upsert: false });
  if (error) throw error;
  const { data } = supabase.storage.from('whatsapp-media').getPublicUrl(caminho);
  const tipo: Midia['tipo'] = contentType.startsWith('image/') ? 'imagem' : arquivo.type.startsWith('audio/') ? 'audio' : arquivo.type.startsWith('video/') ? 'video' : 'arquivo';
  return { tipo, url: data.publicUrl, nome: arquivo.name };
}

// ---------- Modelos prontos ----------
const p = (id: string, tipo: TipoPasso, x: number, y: number, dados: any, saidas: Record<string, string | null> = {}): Passo => ({ id, tipo, x, y, dados, saidas });

export const MODELOS: { id: string; nome: string; descricao: string; cor: string; montar: () => Omit<Bot, 'id' | 'lancados' | 'concluidos'> }[] = [
  {
    id: 'boas-vindas', nome: 'Bot de boas-vindas', descricao: 'Cumprimenta e pergunta o que o cliente precisa.', cor: '#d9f99d',
    montar: () => ({
      nome: 'Boas-vindas', ativo: false, gatilhos: [{ tipo: 'nova_conversa' }], inicio: 'a',
      passos: [
        p('a', 'mensagem', 0, 0, { texto: 'Olá! {saudacao}. Seja bem-vindo ao atendimento Rafa Arts Graphics! 🎨✨' }, { proximo: 'b' }),
        p('b', 'pausa', 320, 0, { modo: 'tempo', segundos: 3 }, { proximo: 'c' }),
        p('c', 'mensagem', 640, 0, { texto: 'Como podemos te ajudar hoje? Orçamento, pedido ou conhecer nossos serviços?' }, { proximo: null }),
      ],
    }),
  },
  {
    id: 'orcamento', nome: 'Pedir orçamento', descricao: 'Entende o serviço com IA e pede medidas e foto.', cor: '#fbcfe8',
    montar: () => ({
      nome: 'Orçamento', ativo: false, gatilhos: [{ tipo: 'palavra_chave', valor: 'orçamento' }], inicio: 'a',
      passos: [
        p('a', 'mensagem', 0, 0, { texto: 'Claro! Qual serviço você precisa? (adesivo, fachada, banner, envelopamento...)' }, { proximo: 'b' }),
        p('b', 'pausa', 320, 0, { modo: 'resposta', timeoutSegundos: 3600 }, { resposta: 'c', timeout: null }),
        p('c', 'condicao_ia', 640, 0, { opcoes: [{ descricao: 'O cliente quer envelopamento de carro, moto ou objeto' }, { descricao: 'O cliente quer fachada, placa ou letreiro' }] }, { o0: 'd', o1: 'e', senao: 'f' }),
        p('d', 'mensagem', 980, -160, { texto: 'Qual o veículo (modelo e ano) e se é total ou parcial? Se puder, manda uma foto.' }, { proximo: null }),
        p('e', 'mensagem', 980, 0, { texto: 'Me manda uma foto do local e as medidas aproximadas (largura x altura).' }, { proximo: null }),
        p('f', 'mensagem', 980, 160, { texto: 'Me passa o tamanho, a quantidade e se já tem a arte. A equipe já te responde!' }, { proximo: null }),
      ],
    }),
  },
  {
    id: 'agendamento', nome: 'Confirme agendamentos', descricao: 'Pergunta se o cliente confirma a visita ou a instalação.', cor: '#fde68a',
    montar: () => ({
      nome: 'Confirmar agendamento', ativo: false, gatilhos: [{ tipo: 'manual' }], inicio: 'a',
      passos: [
        p('a', 'mensagem', 0, 0, { texto: 'Olá, {nome}! Passando para confirmar nosso horário. Podemos manter?' }, { proximo: 'b' }),
        p('b', 'pausa', 320, 0, { modo: 'resposta', timeoutSegundos: 86400 }, { resposta: 'c', timeout: null }),
        p('c', 'condicao_ia', 640, 0, { opcoes: [{ descricao: 'O cliente confirmou' }, { descricao: 'O cliente quer remarcar ou cancelar' }] }, { o0: 'd', o1: 'e', senao: null }),
        p('d', 'mensagem', 980, -80, { texto: 'Perfeito, está confirmado! 👍' }, { proximo: null }),
        p('e', 'mensagem', 980, 80, { texto: 'Sem problemas! Qual dia e horário ficam melhor pra você?' }, { proximo: null }),
      ],
    }),
  },
];

// ---------- Mídias guardadas por ID (como no Kommo) ----------
// Quando você envia a foto/áudio de um passo que veio do Kommo, o CRM guarda "ID do Kommo → arquivo".
// Na próxima importação de qualquer JSON com o mesmo ID, a mídia já entra preenchida.
const TIPO_MIDIA_GUARDADA = 'midia_bot';

export async function guardarMidiaPorId(idKommo: string, midia: { tipo: string; url: string; nome?: string }) {
  if (!idKommo || !midia?.url) return;
  const { data } = await supabase.from('robozinho_knowledge').select('id').eq('company_id', COMPANY_ID)
    .eq('tipo', TIPO_MIDIA_GUARDADA).eq('titulo', idKommo).maybeSingle();
  if (data?.id) {
    await supabase.from('robozinho_knowledge').update({ campos: midia, updated_at: new Date().toISOString() }).eq('id', data.id);
  } else {
    await supabase.from('robozinho_knowledge').insert({ company_id: COMPANY_ID, tipo: TIPO_MIDIA_GUARDADA, status: 'approved', titulo: idKommo, conteudo: '', campos: midia, created_by_name: 'Bots' });
  }
}

/** Preenche as mídias dos passos importados que já têm arquivo guardado. Devolve quantas preencheu. */
export async function preencherMidiasGuardadas(passos: Passo[]): Promise<{ passos: Passo[]; preenchidas: number }> {
  const ids = [...new Set(passos.map(p => p.dados?.midiaKommo).filter(Boolean))] as string[];
  if (!ids.length) return { passos, preenchidas: 0 };
  const { data } = await supabase.from('robozinho_knowledge').select('titulo,campos').eq('company_id', COMPANY_ID)
    .eq('tipo', TIPO_MIDIA_GUARDADA).in('titulo', ids);
  const mapa = new Map((data || []).map((r: any) => [r.titulo, r.campos]));
  let preenchidas = 0;
  const novos = passos.map(p => {
    const m = p.dados?.midiaKommo && mapa.get(p.dados.midiaKommo);
    if (!m?.url || p.dados.midia?.url) return p;
    preenchidas++;
    const { midiaPendente, ...resto } = p.dados;
    return { ...p, dados: { ...resto, midia: m } };
  });
  return { passos: novos, preenchidas };
}
