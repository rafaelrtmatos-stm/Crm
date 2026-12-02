// Robozinho Rafa — AGENTE DE IA (resposta automática no WhatsApp).
//
// Chamado pelo webhook (api/whatsapp-webhook.js), sempre em segundo plano (waitUntil), para cada
// mensagem NOVA recebida de cliente individual. Responde em dois casos:
//   A. Agente de IA escolhido NESTA conversa (menu do chat) — responde mesmo com as chaves gerais
//      desligadas: escolher o agente para um contato já é a autorização.
//   B. Pelas chaves gerais: "Robozinho Rafa ativo" + "Resposta do agente" ligados, modo padrão "Agente
//      de IA" e o tipo de contato liberado (meus contatos / veio de anúncio / todos os outros).
// Nos dois casos: o número não pode estar em "Nunca responder a" e nenhum atendente pode ter
// respondido essa conversa nas últimas X horas.
// As SUGESTÕES do chat não passam por aqui (são outra coisa, sempre no clique do atendente).
//
// Estado de cada conversa: robozinho_knowledge tipo 'agente_estado' (titulo = telefone, campos = estado).

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders, EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME } from './whatsapp-config.js';
import { carregarConfigRobozinho, carregarConhecimentoExtra, montarBlocoConhecimento } from './conhecimento.js';
import { gerarTextoGroq } from './groq-chat.js';
import { historicoCompras } from './historico-compras.js';
import { buscarReferencias, montarBlocoReferencias, palavrasDoAssunto } from './referencias.js';
import { trechosRelevantes, itensRelevantes, ultimasLetras } from './contexto.js';
import { entenderMidias } from './midia-ia.js';

const FUSO = 'America/Belem'; // mesmo horário de Santarém (UTC-3, sem horário de verão)
const ESPERA_AGRUPAR_MS = Number(process.env.AGENTE_ESPERA_MS ?? 8000); // cliente costuma mandar várias mensagens seguidas: responde uma vez só
const URL_PUBLICA = process.env.APP_BASE_URL || 'https://pro.rafaartsgraphics.com.br';

// ---------- config (mesma estrutura de src/lib/robozinhoAgente.ts) ----------
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
const HORARIO_PADRAO = {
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
};

export function lerAgente(qr) {
  const s = qr?.agente || {};
  const ra = s.respostaAutomatica || {};
  return {
    instrucoes: { usarEmojis: true, compartilharPrecos: true, acompanhamento23h: false, consultarRespostasRecentes: true, ...(s.instrucoes || {}) },
    acoes: {
      pedirInformacoes: { ativo: false, quando: '', campos: [], ...(s.acoes?.pedirInformacoes || {}) },
      agendamentos: { ativo: false, tipos: [], ...(s.acoes?.agendamentos || {}) },
      pedidosEstoque: { ativo: false, ...(s.acoes?.pedidosEstoque || {}) },
      pagamento: { ativo: false, ...(s.acoes?.pagamento || {}) },
    },
    respostaAutomatica: {
      ativa: ra.ativa === true,
      modoPadrao: ['manual', 'sugestoes', 'agente'].includes(ra.modoPadrao) ? ra.modoPadrao : 'sugestoes',
      publico: { contatos: true, anuncios: true, outros: true, ...(ra.publico || {}) },
      nuncaResponder: Array.isArray(ra.nuncaResponder) ? ra.nuncaResponder.map((n) => String(n).replace(/\D/g, '')) : [],
      horario: { ...HORARIO_PADRAO, ...(ra.horario || {}), dias: { ...HORARIO_PADRAO.dias, ...(ra.horario?.dias || {}) } },
      mensagens: {
        boasVindas: 'Olá! {saudacao}. Seja bem-vindo ao atendimento Rafa Arts Graphics! 🎨✨',
        foraDoHorario: 'Olá! {saudacao}. Seja bem-vindo ao atendimento Rafa Arts Graphics! 🎨✨\nNo momento estamos fechados e voltamos {volta}. Pode deixar aqui o que você precisa que respondemos assim que abrirmos.\n\n{horario}',
        ...(ra.mensagens || {}),
      },
      pausaAposAtendenteHoras: Number.isFinite(Number(ra.pausaAposAtendenteHoras)) ? Number(ra.pausaAposAtendenteHoras) : 12,
    },
  };
}

// ---------- horário (no fuso da loja) ----------
export function agoraLocal(data = new Date()) {
  const partes = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  }).formatToParts(data).map((p) => [p.type, p.value]));
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(partes.weekday);
  return { dia, minutos: Number(partes.hour) * 60 + Number(partes.minute), hora: Number(partes.hour), chave: `${partes.year}-${partes.month}-${partes.day}` };
}
const min = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const fim = (hhmm) => (min(hhmm) === 0 ? 1440 : min(hhmm));
const fmtHora = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return `${h}h${m ? String(m).padStart(2, '0') : ''}`; };

export function estaAberto(h, data = new Date()) {
  if (h.modo === 'sempre') return true;
  const l = agoraLocal(data);
  if (h.fechadoHoje && h.fechadoHoje === l.chave) return false;
  return (h.dias[DIAS[l.dia]] || []).some((p) => l.minutos >= min(p.de) && l.minutos < fim(p.ate));
}

const NOME_DIA = { dom: 'domingo', seg: 'segunda-feira', ter: 'terça-feira', qua: 'quarta-feira', qui: 'quinta-feira', sex: 'sexta-feira', sab: 'sábado' };
export function quandoVolta(h, data = new Date()) {
  const l = agoraLocal(data);
  if (h.fechadoHoje !== l.chave) {
    const prox = (h.dias[DIAS[l.dia]] || []).find((p) => min(p.de) > l.minutos);
    if (prox) return `às ${fmtHora(prox.de)}`;
  }
  for (let i = 1; i <= 7; i++) {
    const d = DIAS[(l.dia + i) % 7];
    const p = (h.dias[d] || [])[0];
    if (p) return `${i === 1 ? 'amanhã' : NOME_DIA[d]} às ${fmtHora(p.de)}`;
  }
  return 'em breve';
}
export function textoHorario(h) {
  const nomes = { seg: 'Segunda', ter: 'Terça', qua: 'Quarta', qui: 'Quinta', sex: 'Sexta', sab: 'Sábado', dom: 'Domingo' };
  const linhas = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom']
    .filter((d) => (h.dias[d] || []).length)
    .map((d) => `${nomes[d]}: ${h.dias[d].map((p) => `${fmtHora(p.de)} às ${fmtHora(p.ate)}`).join(' | ')}`);
  return `Nosso horário:\n${linhas.join('\n')}`;
}
export function preencher(texto, h, data = new Date()) {
  const { hora } = agoraLocal(data);
  const saudacao = hora < 5 ? 'Boa noite' : hora < 12 ? 'Bom dia' : hora < 18 ? 'Boa tarde' : 'Boa noite';
  return String(texto || '').replace(/\{saudacao\}/g, saudacao).replace(/\{volta\}/g, quandoVolta(h, data)).replace(/\{horario\}/g, textoHorario(h));
}

// Houve algum momento aberto entre `desde` e agora? (pra mandar o aviso de fechado uma vez por período)
export function abriuDesde(h, desde, agora = new Date()) {
  for (let t = new Date(desde).getTime() + 15 * 60000; t <= agora.getTime(); t += 15 * 60000) {
    if (estaAberto(h, new Date(t))) return true;
  }
  return false;
}

// ---------- banco ----------
async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[agente] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

export async function lerEstado(phone) {
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.agente_estado&titulo=eq.${encodeURIComponent(phone)}&select=id,campos&order=updated_at.desc&limit=1`);
  return linhas?.[0] || null;
}

export async function gravarEstado(phone, atual, mudancas) {
  const campos = { ...(atual?.campos || {}), ...mudancas };
  const agora = new Date().toISOString();
  if (atual?.id) {
    await rest(`robozinho_knowledge?id=eq.${atual.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos, updated_at: agora }) });
    return { id: atual.id, campos };
  }
  const criado = await rest('robozinho_knowledge', {
    method: 'POST', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'agente_estado', titulo: phone, conteudo: '', campos, status: 'approved', updated_at: agora, created_by_name: 'Robozinho (agente)' }),
  });
  return { id: criado?.[0]?.id, campos };
}

// ---------- envio ----------
async function enviarTexto(phone, texto) {
  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY) throw new Error('[agente] Evolution não configurada');
  const r = await fetch(`${EVOLUTION_API_URL}/message/sendText/${INSTANCE_NAME}`, {
    method: 'POST',
    headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: `${phone}@s.whatsapp.net`, text: texto }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`[agente] envio falhou HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j = await r.json().catch(() => null);
  return j?.key?.id || null;
}

// ---------- quem enviou (ícone no chat: Bot / IA / CRM / Celular) ----------
// Bots e Agente anotam o que enviam em agente_estado.textosIa ({ t, em, por, id }). O webhook, ao receber o
// eco da mensagem enviada, usa isso para gravar crm_messages.sender_name = 'Bot: NOME' / 'Agente de IA'
// em vez de 'Celular'. Se o eco chegar antes da anotação do id, marcarOrigemPorId corrige depois.
export const ORIGEM_IA = 'Agente de IA';
export async function origemDaSaida(phone, texto, id) {
  const estado = await lerEstado(phone).catch(() => null);
  const t = String(texto || '').trim().slice(0, 500);
  const achou = (estado?.campos?.textosIa || []).slice().reverse().find((x) =>
    (id && x.id === id) || (t && x.t === t && Date.now() - new Date(x.em).getTime() < 10 * 60000));
  return achou ? (achou.por || ORIGEM_IA) : null;
}
export async function marcarOrigemPorId(phone, id, por) {
  if (!id || !por) return;
  await rest(`crm_messages?whatsapp_message_id=eq.${encodeURIComponent(id)}&direction=eq.outgoing`, {
    method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ sender_name: por }),
  }).catch(() => null);
}

// Guarda os textos que o robô mandou, pra reconhecer o "eco" dele no webhook e não confundir com atendente.
// Registra ANTES de enviar: o eco do envio pode chegar no webhook antes do envio terminar.
async function enviarERegistrar(phone, estado, texto) {
  const item = { t: texto.trim().slice(0, 500), em: new Date().toISOString(), por: ORIGEM_IA };
  const recentes = [...(estado?.campos?.textosIa || []), item].slice(-8);
  let novo = await gravarEstado(phone, estado, { textosIa: recentes, ultimaRespostaIaEm: new Date().toISOString() });
  const id = await enviarTexto(phone, texto);
  if (id) {
    novo = await gravarEstado(phone, novo, { textosIa: (novo.campos.textosIa || []).map((x) => (x === item || (x.t === item.t && x.em === item.em) ? { ...x, id } : x)) }).catch(() => novo);
    await marcarOrigemPorId(phone, id, ORIGEM_IA);
  }
  return novo;
}

// ---------- quem é o contato ----------
function veioDeAnuncio(msg) {
  const ctx = msg?.contextInfo || msg?.message?.extendedTextMessage?.contextInfo || msg?.message?.contextInfo || {};
  return Boolean(ctx.externalAdReply || ctx.conversionSource || ctx.entryPointConversionSource || ctx.ctwaClid);
}
async function ehContato(phone) {
  const linhas = await rest(`leads?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(phone)}&select=full_name,contact_name&limit=1`).catch(() => null);
  const l = linhas?.[0];
  return Boolean(l && (l.full_name || l.contact_name));
}

// ---------- IA ----------
// Textos do cliente para achar o assunto: a mensagem nova primeiro, depois as anteriores dele (mais novas antes).
function textosDoCliente(mensagem, conversa) {
  const anteriores = String(conversa || '').split('\n').filter((l) => l.startsWith('Cliente: ')).map((l) => l.slice(9)).reverse().slice(0, 3);
  return [mensagem, ...anteriores];
}
async function referenciasRecentes(agente, mensagem, conversa, phone) {
  if (agente.instrucoes.consultarRespostasRecentes === false) return '';
  return montarBlocoReferencias(await buscarReferencias(textosDoCliente(mensagem, conversa), phone).catch(() => []));
}
async function historicoLinhas(phone) {
  const linhas = await rest(`crm_messages?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(phone)}&select=id,phone,direction,text,content_type,media_url,whatsapp_message_id&order=created_at.desc&limit=12`).catch(() => null);
  return (linhas || []).reverse();
}
async function historico(phone) { return historicoTexto(await historicoLinhas(phone)); }
// `midias`: id da mensagem → o que a IA deve entender dela (áudio transcrito, foto descrita, vídeo) — ver midia-ia.js.
function historicoTexto(linhas, midias = new Map()) {
  return linhas.filter((m) => m.text || midias.has(m.id))
    .map((m) => `${m.direction === 'incoming' ? 'Cliente' : 'Rafa Arts'}: ${String(midias.get(m.id) || m.text).slice(0, 600)}`).join('\n');
}

async function produtosTexto(comEstoque) {
  const linhas = await rest('produtos?is_active=eq.true&select=name,sale_price,current_stock,controla_estoque&limit=60').catch(() => null);
  return (linhas || []).map((p) => `- ${p.name}: R$ ${Number(p.sale_price || 0).toFixed(2).replace('.', ',')}${comEstoque && p.controla_estoque !== false ? ` (estoque: ${Number(p.current_stock) || 0})` : ''}`).join('\n');
}

async function linkPagamentoAberto(phone) {
  const agora = new Date().toISOString();
  const linhas = await rest(`pagamento_links?status=eq.ativo&cliente_phone=like.*${encodeURIComponent(phone.slice(-8))}&expira_em=gt.${encodeURIComponent(agora)}&select=token&order=expira_em.desc&limit=1`).catch(() => null);
  return linhas?.[0]?.token ? `${URL_PUBLICA}/pagar/${linhas[0].token}` : null;
}

function montarPrompt({ agente, qr, extra, conversa, mensagem, nome, produtos, dadosCliente, compras, horario, aberto, referencias = '' }) {
  // Só o que tem a ver com o assunto (limite de tokens da Groq): ver contexto.js.
  const palavras = palavrasDoAssunto(textosDoCliente(mensagem, conversa), 6);
  const abertoAgora = typeof aberto === 'boolean' ? aberto : (horario ? estaAberto(horario, new Date()) : true);
  const { acoes } = agente;
  const blocos = itensRelevantes(Array.isArray(qr.memory_blocks) ? qr.memory_blocks : [], palavras, 2000, (b) => `${b.title} ${b.content}`, (b) => `- [${b.title}]: ${String(b.content || '').slice(0, 600)}`);
  const produtosEnxutos = itensRelevantes(String(produtos || '').split('\n').filter(Boolean), palavras, 1200, (l) => l, (l) => l);
  const capacidades = [];
  if (acoes.pedirInformacoes.ativo && acoes.pedirInformacoes.campos.length) {
    capacidades.push(`- PEDIR INFORMAÇÕES: ${acoes.pedirInformacoes.quando || 'quando fizer sentido'}, pergunte (uma ou duas por vez) o que ainda falta entre: ${acoes.pedirInformacoes.campos.join(', ')}. Já sabemos: ${JSON.stringify(dadosCliente || {})}. Devolva o que o cliente informou em "dados_cliente".`);
  }
  if (acoes.agendamentos.ativo && acoes.agendamentos.tipos.length) {
    capacidades.push(`- AGENDAMENTO: tipos disponíveis: ${acoes.agendamentos.tipos.map((t) => `${t.nome} (${t.duracaoMin} min, ${t.presencial ? 'presencial' : 'online'}, pedir: ${t.pedir.join(', ') || 'nada'})`).join('; ')}. Só proponha horários dentro do horário de atendimento. Quando o cliente confirmar dia e hora, preencha "agendamento" e diga que a equipe vai confirmar.`);
  }
  if (acoes.pagamento.ativo) capacidades.push('- PAGAMENTO: se o cliente quiser pagar um pedido, marque "enviar_link_pagamento": true (o sistema manda o link se houver um aberto). Nunca invente valor nem chave PIX.');
  capacidades.push('- Se não souber responder com certeza, se for reclamação, negociação de preço/desconto, prazo urgente ou algo fora do conhecimento, marque "encaminhar_humano": true e diga com naturalidade que a equipe já vai responder.');

  return `Você é o atendente virtual da Rafa Arts Graphics (gráfica, adesivos, comunicação visual e envelopamento), respondendo pelo WhatsApp.
Responda como uma pessoa da equipe: curto (1 a 3 frases), natural, em português do Brasil, uma pergunta por vez. Não diga que é robô a menos que perguntem.
💛 SEMPRE, independente de qualquer outra instrução (mesmo regras firmes como cobrança, cancelamento ou recusa): seja muito educado(a), gentil e carinhoso(a) com o cliente. Agradeça, trate pelo nome quando souber, e diga "não" com delicadeza, oferecendo uma alternativa. Nunca responda seco, frio ou ríspido.

🕒 HORÁRIO DE ATENDIMENTO (fuso de Santarém):
${horario ? `${textoHorario(horario)}\nAgora: ${abertoAgora ? 'ABERTO' : `FECHADO (voltamos ${quandoVolta(horario, new Date())}). Pode atender e adiantar o que der; se precisar da equipe, diga com naturalidade que ela responde quando abrir.`}` : '(não informado)'}

🏢 INFORMAÇÕES DA EMPRESA:
${trechosRelevantes(qr.company_info, palavras, 3500) || 'Rafa Arts — Comunicação Visual, Gráfica e Personalizados.'}

✅ COMO RESPONDER:
${qr.positive_script || ''}

⛔ NUNCA:
${qr.negative_script || ''}

🧠 MEMÓRIA:
${blocos || '(vazia)'}

🛒 PRODUTOS E PREÇOS DO PDV:
${produtosEnxutos || '(sem produtos cadastrados)'}

${montarBlocoConhecimento(extra, agente.instrucoes, palavras)}

🧾 HISTÓRICO DE COMPRAS DESTE CLIENTE NO PDV:
${compras || '(nenhuma compra encontrada)'}

🔧 O QUE VOCÊ PODE FAZER:
${capacidades.join('\n')}
${referencias ? `\n${referencias}\n` : ''}
CONVERSA ATÉ AGORA:
${ultimasLetras(conversa, 2500) || '(primeira mensagem)'}

ÚLTIMA MENSAGEM DO CLIENTE${nome ? ` (${nome})` : ''}:
"${mensagem}"

Responda SOMENTE em JSON, no formato:
{"resposta": "texto a enviar (vazio se for só encaminhar)", "encaminhar_humano": false, "dados_cliente": {}, "agendamento": null, "enviar_link_pagamento": false}
"agendamento", quando houver: {"tipo": "...", "inicio": "AAAA-MM-DDTHH:MM", "nome": "...", "observacao": "..."}`;
}

// ---------- entrada principal (webhook) ----------
export async function responderComoAgente({ phone, text, msg, senderName }) {
  try {
    if (!phone || !text) return;
    const { ativo, qr } = await carregarConfigRobozinho();
    const agente = lerAgente(qr);
    const ra = agente.respostaAutomatica;
    if (ra.nuncaResponder.includes(phone)) return;

    let estado = await lerEstado(phone);
    const escolhidoNaConversa = estado?.campos?.modo === 'agente';
    const peloGeral = ativo && ra.ativa && (estado?.campos?.modo || ra.modoPadrao) === 'agente';
    if (!escolhidoNaConversa && !peloGeral) return;

    const ultimoHumano = estado?.campos?.ultimoHumanoEm ? new Date(estado.campos.ultimoHumanoEm).getTime() : 0;
    if (ultimoHumano && Date.now() - ultimoHumano < ra.pausaAposAtendenteHoras * 3600000) return;

    if (!escolhidoNaConversa) { // escolhido no contato: não depende do tipo de contato
      const anuncio = veioDeAnuncio(msg);
      const contato = anuncio ? false : await ehContato(phone);
      const liberado = anuncio ? ra.publico.anuncios : contato ? ra.publico.contatos : ra.publico.outros;
      if (!liberado) return;
    }

    // Agrupa mensagens seguidas: marca esta como a mais recente, espera e só segue se nenhuma outra chegou.
    const marca = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    estado = await gravarEstado(phone, estado, { ultimaMarca: marca, ultimaMensagemClienteEm: new Date().toISOString() });
    await new Promise((ok) => setTimeout(ok, ESPERA_AGRUPAR_MS));
    estado = await lerEstado(phone);
    if (estado?.campos?.ultimaMarca !== marca) return;
    const humanoDepois = estado?.campos?.ultimoHumanoEm && new Date(estado.campos.ultimoHumanoEm).getTime() > ultimoHumano;
    if (humanoDepois) return; // atendente respondeu enquanto esperava

    const agora = new Date();
    // Agente escolhido NA CONVERSA: a própria IA conversa, a qualquer hora, como uma pessoa — sem os textos
    // prontos de "estamos fechados" e de boas-vindas (ela recebe o horário no prompt e fala disso se preciso).
    if (!escolhidoNaConversa && !estaAberto(ra.horario, agora)) {
      const ultimoAviso = estado?.campos?.ultimoAvisoFechadoEm;
      if (ultimoAviso && !abriuDesde(ra.horario, ultimoAviso, agora)) return; // já avisou neste período fechado
      estado = await enviarERegistrar(phone, estado, preencher(ra.mensagens.foraDoHorario, ra.horario, agora));
      await gravarEstado(phone, estado, { ultimoAvisoFechadoEm: agora.toISOString() });
      return;
    }

    if (!escolhidoNaConversa && !estado?.campos?.boasVindasEm) {
      estado = await enviarERegistrar(phone, estado, preencher(ra.mensagens.boasVindas, ra.horario, agora));
      estado = await gravarEstado(phone, estado, { boasVindasEm: agora.toISOString() });
    }

    const [extra, linhas, produtos, compras] = await Promise.all([
      carregarConhecimentoExtra(),
      historicoLinhas(phone),
      produtosTexto(agente.acoes.pedidosEstoque.ativo),
      historicoCompras(phone),
    ]);
    // Áudio, foto e vídeo do cliente: a IA entende antes de responder (só aqui, com a IA atendendo).
    const midias = await entenderMidias(linhas).catch(() => new Map());
    const conversa = historicoTexto(linhas, midias);
    // A mensagem "atual" que a IA responde: se for mídia, o que ela entendeu dela.
    const idAtual = msg?.key?.id;
    const linhaAtual = idAtual ? linhas.find((l) => l.whatsapp_message_id === idAtual) : null;
    if (linhaAtual && midias.has(linhaAtual.id)) text = midias.get(linhaAtual.id);
    const referencias = await referenciasRecentes(agente, text, conversa, phone);
    let saida = null;
    const resultado = await gerarTextoGroq({
      prompt: montarPrompt({ agente, qr, extra, conversa, mensagem: text, nome: senderName, produtos, dadosCliente: estado?.campos?.dadosCliente, compras, horario: ra.horario, referencias }),
      temperature: 0.4, maxTokens: 600, json: true, timeoutMs: 15000, tag: 'agente',
      validar: (t) => { try { saida = JSON.parse(t.replace(/```json|```/gi, '').trim()); return typeof saida === 'object' && saida !== null; } catch { return false; } },
    });
    if (!resultado || !saida) return; // IA fora do ar: não manda nada, a conversa segue aguardando atendente

    const resposta = String(saida.resposta || '').trim();
    if (resposta) estado = await enviarERegistrar(phone, estado, resposta.slice(0, 1500));

    const mudancas = {};
    if (agente.acoes.pedirInformacoes.ativo && saida.dados_cliente && typeof saida.dados_cliente === 'object') {
      mudancas.dadosCliente = { ...(estado?.campos?.dadosCliente || {}), ...saida.dados_cliente };
    }
    if (saida.encaminhar_humano) mudancas.encaminhadoEm = new Date().toISOString();
    if (Object.keys(mudancas).length) estado = await gravarEstado(phone, estado, mudancas);

    if (agente.acoes.agendamentos.ativo && saida.agendamento && typeof saida.agendamento === 'object') {
      const a = saida.agendamento;
      const tipo = agente.acoes.agendamentos.tipos.find((t) => t.nome === a.tipo);
      // "inicio" vem no horário local da loja (UTC-3).
      const inicio = a.inicio && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(a.inicio) ? new Date(`${a.inicio.slice(0, 16)}:00-03:00`).toISOString() : null;
      await rest('robozinho_knowledge', {
        method: 'POST', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          company_id: COMPANY_ID, tipo: 'agendamento', status: 'approved', titulo: phone,
          conteudo: String(a.observacao || '').slice(0, 500),
          campos: { tipo: a.tipo || tipo?.nome || 'Agendamento', inicio, nome: a.nome || senderName || '', telefone: phone, duracaoMin: tipo?.duracaoMin || 60, status: 'pendente' },
          created_by_name: 'Robozinho (agente)',
        }),
      });
    }

    if (agente.acoes.pagamento.ativo && saida.enviar_link_pagamento) {
      const link = await linkPagamentoAberto(phone);
      if (link) await enviarERegistrar(phone, estado, `Aqui está o link para pagamento:\n${link}`);
    }
  } catch (err) {
    console.error('[agente] erro (não afeta o recebimento da mensagem):', err?.message || err);
  }
}

// Mensagem enviada pelo número da loja (CRM ou celular). Se não foi o próprio robô, é atendente:
// registra pra pausar o agente nessa conversa.
export async function registrarSaidaDaLoja({ phone, text, id }) {
  try {
    if (!phone) return;
    const estado = await lerEstado(phone);
    if (!estado) return; // conversa nunca passou pelo agente: nada a pausar
    if (await origemDaSaida(phone, text, id)) return; // foi bot ou IA, não atendente
    await gravarEstado(phone, estado, { ultimoHumanoEm: new Date().toISOString() });
  } catch (err) {
    console.error('[agente] erro ao registrar resposta do atendente:', err?.message || err);
  }
}

// ---------- acompanhamento depois de 23h (chamado pelo cron de mensagens agendadas, a cada minuto) ----------
export async function enviarAcompanhamentos() {
  try {
    const { ativo, qr } = await carregarConfigRobozinho();
    const agente = lerAgente(qr);
    if (!agente.instrucoes.acompanhamento23h) return;
    const geralLigado = ativo && agente.respostaAutomatica.ativa;
    const limiteInicio = new Date(Date.now() - 24 * 3600000).toISOString();
    const limiteFim = new Date(Date.now() - 23 * 3600000).toISOString();
    const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.agente_estado&campos->>ultimaRespostaIaEm=gte.${encodeURIComponent(limiteInicio)}&campos->>ultimaRespostaIaEm=lte.${encodeURIComponent(limiteFim)}&select=id,titulo,campos&limit=5`); // poucos por minuto: o cron tem ~8 s
    for (const linha of linhas || []) {
      const c = linha.campos || {};
      if (c.acompanhamentoEm && c.acompanhamentoEm >= c.ultimaRespostaIaEm) continue;
      if (c.ultimaMensagemClienteEm && c.ultimaMensagemClienteEm > c.ultimaRespostaIaEm) continue; // cliente respondeu
      // Agente escolhido nesta conversa, ou pelas chaves gerais (mesma regra da resposta).
      if (c.modo !== 'agente' && !(geralLigado && (c.modo || agente.respostaAutomatica.modoPadrao) === 'agente')) continue;
      if (c.ultimoHumanoEm && Date.now() - new Date(c.ultimoHumanoEm).getTime() < agente.respostaAutomatica.pausaAposAtendenteHoras * 3600000) continue;
      const conversa = await historico(linha.titulo);
      const r = await gerarTextoGroq({
        prompt: `Você é da equipe da Rafa Arts Graphics. O cliente parou de responder há quase 24h. Escreva UMA mensagem curta e gentil de acompanhamento, retomando o assunto, sem pressionar. Só o texto.\n\nCONVERSA:\n${conversa}`,
        temperature: 0.5, maxTokens: 200, timeoutMs: 10000, tag: 'agente-acompanhamento',
      });
      if (!r?.texto) continue;
      const estado = await enviarERegistrar(linha.titulo, { id: linha.id, campos: c }, r.texto.replace(/^"|"$/g, '').slice(0, 800));
      await gravarEstado(linha.titulo, estado, { acompanhamentoEm: new Date().toISOString() });
    }
  } catch (err) {
    console.error('[agente] erro no acompanhamento:', err?.message || err);
  }
}

function ensinadosDoAssunto(extra, mensagem, conversa) {
  const chaves = palavrasDoAssunto(textosDoCliente(mensagem, conversa), 6).map((p) => p.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
  if (!chaves.length) return [];
  return (extra?.ensinados || []).filter((i) => {
    const t = `${i.titulo} ${i.conteudo}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return chaves.some((c) => t.includes(c));
  }).slice(0, 5).map((i) => i.titulo);
}

// ---------- simulador (Integrações → Robozinho Rafa → Testar Robozinho) ----------
// Mesmas instruções, conhecimento e produtos do Agente no WhatsApp, mas NADA é enviado nem gravado.
// `conversa` = mensagens anteriores [{ de: 'cliente' | 'atendente', texto }]; `mensagem` = a nova do cliente.
export async function simularAgente({ conversa = [], mensagem, nome = '', fechado = false }) {
  const { qr } = await carregarConfigRobozinho();
  const agente = lerAgente(qr);
  const [extra, produtos] = await Promise.all([carregarConhecimentoExtra(), produtosTexto(agente.acoes.pedidosEstoque.ativo)]);
  const historicoTexto = (Array.isArray(conversa) ? conversa : []).slice(-12).filter((m) => m?.texto)
    .map((m) => `${m.de === 'cliente' ? 'Cliente' : 'Rafa Arts'}: ${String(m.texto).slice(0, 600)}`).join('\n');
  const refs = agente.instrucoes.consultarRespostasRecentes === false ? [] : await buscarReferencias(textosDoCliente(String(mensagem || ''), historicoTexto), '').catch(() => []);
  const referencias = montarBlocoReferencias(refs);
  let saida = null;
  const resultado = await gerarTextoGroq({
    prompt: montarPrompt({ agente, qr, extra, conversa: historicoTexto, mensagem: String(mensagem || '').slice(0, 1500), nome, produtos, dadosCliente: {}, compras: '', horario: agente.respostaAutomatica.horario, aberto: fechado ? false : undefined, referencias }),
    temperature: 0.4, maxTokens: 600, json: true, timeoutMs: 20000, tag: 'agente-simulador',
    validar: (t) => { try { saida = JSON.parse(t.replace(/```json|```/gi, '').trim()); return typeof saida === 'object' && saida !== null; } catch { return false; } },
  });
  if (!resultado || !saida) throw Object.assign(new Error('A IA não respondeu agora (limite da Groq ou fora do ar). Tente de novo em alguns segundos.'), { status: 503 });
  return {
    resposta: String(saida.resposta || '').trim().slice(0, 1500),
    encaminharHumano: !!saida.encaminhar_humano,
    dadosCliente: saida.dados_cliente && typeof saida.dados_cliente === 'object' ? saida.dados_cliente : {},
    agendamento: saida.agendamento && typeof saida.agendamento === 'object' ? saida.agendamento : null,
    linkPagamento: !!saida.enviar_link_pagamento,
    modelo: resultado?.modelo || null,
    // O que a IA consultou das outras conversas (mostrado no teste para você conferir).
    referencias: refs,
    // Assuntos ensinados pelo dono que têm a ver com a pergunta (mostrado no teste).
    ensinados: ensinadosDoAssunto(extra, String(mensagem || ''), historicoTexto),
  };
}
