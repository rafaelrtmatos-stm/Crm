// RESPOSTAS RECENTES DA LOJA SOBRE O MESMO ASSUNTO (outras conversas).
//
// A IA so via a conversa atual + o cerebro (memoria/PDV). Se o cerebro diz "tanque R$ 150" mas a loja
// vem passando R$ 250 em varios orcamentos, ela respondia 150. Aqui, antes de responder, procuramos nas
// mensagens que a LOJA enviou (atendentes e celular -- nunca o robo/bots/sistema) nos ultimos 60 dias as
// que falam do mesmo assunto, e entregamos as mais parecidas e recentes como referencia.
// Uma consulta pequena (so texto curto, ate 60 linhas). Falhou: segue sem referencia.

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

const DIAS = 60;
const MAX_REFERENCIAS = 8;

// Palavras que nao dizem o assunto (pergunta, cortesia, verbos comuns).
const VAZIAS = new Set(`
quero queria gostaria quanto quantos quanta valor valores preco precos preço preços fica ficaria seria sairia sai custa custo
voce voces você vocês para pra pro como esse essa esses essas isso isto aquele aquela tem tinha fazem faz fazer feito
uma umas uns dele dela deles delas meu minha meus minhas seu sua seus suas nosso nossa ainda agora hoje amanha amanhã
bom boa dia tarde noite obrigado obrigada tudo bem certo entao então sobre mais menos muito pouco mesmo pode poderia
consegue conseguem tambem também aqui onde quando qual quais porque pois mandar manda enviar envia orçamento orcamento
favor olá ola opa beleza blz show top oque está esta estou sim não nao vou vai vamos tenho temos queremos
`.split(/\s+/).filter(Boolean));

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Palavras do assunto (ex.: "quanto fica o tanque da titan?" -> ["tanque", "titan"]). */
export function palavrasDoAssunto(textos, max = 5) {
  const vistas = new Set();
  const lista = [];
  for (const texto of textos) {
    for (const bruto of String(texto || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if (bruto.length < 3 || /^\d+$/.test(bruto)) continue;
      const chave = semAcento(bruto);
      if (VAZIAS.has(bruto) || VAZIAS.has(chave) || vistas.has(chave)) continue;
      vistas.add(chave);
      lista.push(bruto);
      if (lista.length >= max) return lista;
    }
  }
  return lista;
}

const ehDoRobo = (nome) => {
  const n = String(nome || '');
  return n === 'Agente de IA' || n === 'Sistema' || n.startsWith('Bot');
};
const temValor = (t) => /r\$\s*\d|\d+[.,]\d{2}\b|\d+\s*reais/i.test(t);

const dataCurta = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Santarem' });
};

/**
 * Busca as respostas recentes da loja sobre o assunto das mensagens do cliente.
 * @param {string[]} textosCliente ultima mensagem do cliente primeiro, depois as anteriores
 * @param {string} phoneAtual conversa atual (fica de fora: a IA ja ve essa conversa)
 */
export async function buscarReferencias(textosCliente, phoneAtual = '', fetchFn = fetch) {
  const palavras = palavrasDoAssunto(textosCliente);
  if (!palavras.length) return [];
  const desde = new Date(Date.now() - DIAS * 86400000).toISOString();
  // Palavras so com letras/numeros: seguras dentro do filtro or=(...)
  const filtro = palavras.map((p) => `text.ilike.*${p}*`).join(',');
  const url = `${SUPABASE_URL}/rest/v1/crm_messages?company_id=eq.${COMPANY_ID}&direction=eq.outgoing&created_at=gte.${encodeURIComponent(desde)}`
    + `&or=(${encodeURIComponent(filtro)})&select=phone,text,sender_name,created_at&order=created_at.desc&limit=60`;
  let linhas = [];
  try {
    const r = await fetchFn(url, { headers: supabaseHeaders(), signal: AbortSignal.timeout(5000) });
    if (!r.ok) { console.warn('[referencias] consulta falhou', r.status); return []; }
    linhas = await r.json();
  } catch (err) {
    console.warn('[referencias] consulta falhou:', err?.message || err);
    return [];
  }
  const atual = String(phoneAtual || '').replace(/\D/g, '');
  const chaves = palavras.map(semAcento);
  const vistos = new Set();
  const candidatas = [];
  for (const l of Array.isArray(linhas) ? linhas : []) {
    const texto = String(l.text || '').trim();
    const fone = String(l.phone || '').replace(/\D/g, '');
    if (!texto || texto.length < 8 || ehDoRobo(l.sender_name)) continue;
    if (/link de pagamento|pix copia e cola/i.test(texto)) continue; // cobranca: traz nome do cliente e nao ensina preco
    if (fone.length > 13) continue; // grupo
    if (atual && (fone === atual || fone.slice(-8) === atual.slice(-8))) continue;
    const norm = semAcento(texto);
    if (vistos.has(norm)) continue;
    vistos.add(norm);
    const acertos = chaves.filter((c) => norm.includes(c)).length;
    if (!acertos) continue;
    candidatas.push({ texto, em: l.created_at, pontos: acertos * 2 + (temValor(texto) ? 3 : 0) });
  }
  // Mais parecidas e com valor primeiro; empate: mais recente (a lista ja vem da mais nova).
  return candidatas
    .map((c, i) => ({ ...c, i }))
    .sort((a, b) => (b.pontos - a.pontos) || (a.i - b.i))
    .slice(0, MAX_REFERENCIAS)
    .sort((a, b) => a.i - b.i)
    .map(({ texto, em }) => ({ texto: texto.length > 400 ? `${texto.slice(0, 400)}…` : texto, data: dataCurta(em) }));
}

/** Bloco pronto para o prompt (vazio se nao achou nada). */
export function montarBlocoReferencias(refs) {
  if (!Array.isArray(refs) || !refs.length) return '';
  return `🔎 O QUE A LOJA RESPONDEU RECENTEMENTE SOBRE ESSE ASSUNTO (outras conversas, da mais nova para a mais antiga):
${refs.map((r) => `- ${r.data ? `${r.data}: ` : ''}"${r.texto}"`).join('\n')}
Use isso como referência do que a loja PRATICA HOJE (preços, prazos, modelos que já fez). Se o valor daqui for diferente do catálogo ou da memória, vale o mais recente praticado pela loja. Se os valores variam (ex.: conforme o modelo, tamanho ou material), pergunte o que falta (ex.: o modelo) ou diga "a partir de" — não prometa um valor fechado que não está claro. Nunca cite nomes ou dados de outros clientes.`;
}
