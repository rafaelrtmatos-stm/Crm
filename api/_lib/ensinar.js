// MODO ENSINAR (Testar Robozinho): o dono escreve uma novidade em linguagem normal e o Robozinho
// atualiza o conhecimento por ASSUNTO — sobrescreve o que mudou, mescla o que é complemento e mantém o
// resto. Fica em robozinho_knowledge tipo 'ensinado' (titulo = assunto, conteudo = texto atual,
// campos.historico = versões anteriores para Desfazer). Vale na hora para sugestões, Agente e teste.
// Se a novidade for ambígua, devolve uma pergunta (nada é gravado).

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { gerarTextoGroq } from './groq-chat.js';
import { palavrasDoAssunto } from './referencias.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[ensinar] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pontos = (t, chaves) => chaves.reduce((p, c) => p + (semAcento(t).includes(c) ? 1 : 0), 0);

export function montarPromptEnsinar({ novidade, candidatos, produtos }) {
  const lista = candidatos.length
    ? candidatos.map((c) => `- id: ${c.id}\n  assunto: ${c.titulo}\n  texto: ${c.conteudo}`).join('\n')
    : '(nenhum assunto parecido ainda)';
  const prods = produtos.length
    ? produtos.map((p) => `- id: ${p.id} | ${p.name} | R$ ${Number(p.sale_price || 0).toFixed(2)}`).join('\n')
    : '(nenhum)';
  return `Você organiza o CONHECIMENTO do atendente virtual da Rafa Arts (gráfica e comunicação visual).
O dono da empresa acabou de ensinar uma novidade. Decida o que fazer com ela.

NOVIDADE ENSINADA PELO DONO:
"${novidade}"

ASSUNTOS JÁ CADASTRADOS QUE PODEM SER O MESMO:
${lista}

PRODUTOS DO PDV QUE PODEM SER O MESMO ITEM:
${prods}

COMO DECIDIR:
1. Se a novidade é sobre um assunto já cadastrado acima (mesmo produto/serviço/regra), use "acao": "atualizar" com o "id" dele.
   - SOBRESCREVA o que mudou (ex.: preço antigo vira o novo).
   - MESCLE o que é complemento (ex.: "só à vista" vira uma condição do preço).
   - MANTENHA tudo que a novidade não mencionou (prazo, material, quantidade...).
2. Se é um assunto novo, use "acao": "criar".
3. Se faltar algo essencial para gravar sem risco (ex.: "aumentou o cartão" sem dizer para quanto, ou não dá para saber de qual produto fala), use "acao": "perguntar" e escreva UMA pergunta curta em "pergunta".
4. "conteudo" é o TEXTO FINAL COMPLETO do assunto (não só a mudança): curto, objetivo, em frases simples, com valores e condições.
5. "titulo" é o nome curto do assunto (ex.: "Cartão de visita – preço", "Arte – quando começar").
6. "mudou": lista do que foi trocado [{"antes": "...", "depois": "..."}] (vazia se é assunto novo). "manteve": lista curta do que continuou igual.
7. "produto_pdv": só se a novidade muda claramente o preço base de UM produto da lista acima: {"id": "...", "preco": 300}. Senão null.
8. Nunca invente valores, prazos ou condições que o dono não disse.

Responda SOMENTE em JSON:
{"acao": "atualizar|criar|perguntar", "id": null, "titulo": "", "conteudo": "", "mudou": [], "manteve": [], "pergunta": "", "produto_pdv": null}`;
}

/**
 * @param {{ texto: string, autor?: string, pendente?: { novidade: string, pergunta: string } }} p
 * `pendente`: o Robozinho tinha feito uma pergunta; `texto` é a resposta do dono.
 */
export async function ensinarNovidade({ texto, autor = 'Dono', pendente = null }) {
  const novidade = pendente?.novidade
    ? `${pendente.novidade}\n(Você perguntou: "${pendente.pergunta}" — o dono respondeu: "${texto}")`
    : String(texto || '').trim();
  if (!novidade) throw Object.assign(new Error('Escreva a novidade.'), { status: 400 });

  const palavras = palavrasDoAssunto([novidade], 6);
  const chaves = palavras.map(semAcento);
  const todos = (await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.ensinado&select=id,titulo,conteudo,campos,updated_at&order=updated_at.desc&limit=300`).catch(() => [])) || [];
  const candidatos = todos
    .map((c) => ({ ...c, p: pontos(`${c.titulo} ${c.conteudo}`, chaves) }))
    .filter((c) => c.p > 0)
    .sort((a, b) => b.p - a.p)
    .slice(0, 6);
  let produtos = [];
  if (palavras.length) {
    const filtro = palavras.map((p) => `name.ilike.*${p}*`).join(',');
    produtos = (await rest(`produtos?is_active=eq.true&or=(${encodeURIComponent(filtro)})&select=id,name,sale_price&limit=6`).catch(() => [])) || [];
  }

  let saida = null;
  const resultado = await gerarTextoGroq({
    prompt: montarPromptEnsinar({ novidade, candidatos, produtos }),
    temperature: 0.2, maxTokens: 700, json: true, timeoutMs: 15000, tag: 'robozinho-ensinar',
    validar: (t) => { try { saida = JSON.parse(t.replace(/```json|```/gi, '').trim()); return !!saida && ['atualizar', 'criar', 'perguntar'].includes(saida.acao); } catch { return false; } },
  });
  if (!resultado || !saida) throw Object.assign(new Error('A IA não respondeu agora (limite da Groq ou fora do ar). Tente de novo em alguns segundos.'), { status: 503 });

  if (saida.acao === 'perguntar') {
    return { acao: 'perguntar', pergunta: String(saida.pergunta || 'Pode explicar melhor?').slice(0, 300), pendente: { novidade, pergunta: String(saida.pergunta || '') } };
  }

  const titulo = String(saida.titulo || palavras.join(' ') || 'Novidade').trim().slice(0, 120);
  const conteudo = String(saida.conteudo || novidade).trim().slice(0, 1500);
  const mudou = (Array.isArray(saida.mudou) ? saida.mudou : []).filter((m) => m && (m.antes || m.depois)).slice(0, 6)
    .map((m) => ({ antes: String(m.antes || '').slice(0, 200), depois: String(m.depois || '').slice(0, 200) }));
  const manteve = (Array.isArray(saida.manteve) ? saida.manteve : []).map((x) => String(x).slice(0, 150)).slice(0, 6);
  const agora = new Date().toISOString();

  // Só atualiza um assunto que estava na lista de candidatos (nunca um id inventado).
  const alvo = saida.acao === 'atualizar' ? todos.find((c) => c.id === saida.id) : null;
  let id;
  let anterior = null;
  let campos;
  if (alvo) {
    anterior = { titulo: alvo.titulo, conteudo: alvo.conteudo };
    const historico = [{ titulo: alvo.titulo, conteudo: alvo.conteudo, em: alvo.updated_at || agora }, ...(Array.isArray(alvo.campos?.historico) ? alvo.campos.historico : [])].slice(0, 10);
    campos = { ...(alvo.campos || {}), origem: 'ensinado', historico, ultimaNovidade: novidade.slice(0, 500), por: autor };
    await rest(`robozinho_knowledge?id=eq.${alvo.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ titulo, conteudo, campos, updated_at: agora }) });
    id = alvo.id;
  } else {
    campos = { origem: 'ensinado', historico: [], ultimaNovidade: novidade.slice(0, 500), por: autor };
    const criado = await rest('robozinho_knowledge', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'ensinado', titulo, conteudo, campos, status: 'approved' }),
    });
    id = Array.isArray(criado) ? criado[0]?.id : criado?.id;
  }

  // Sugestão de atualizar o PDV (só se o produto estava na lista e o preço é um número válido).
  let produto = null;
  const pp = saida.produto_pdv;
  const prodAlvo = pp && produtos.find((p) => p.id === pp.id);
  const preco = Number(pp?.preco);
  if (prodAlvo && Number.isFinite(preco) && preco > 0 && Math.abs(preco - Number(prodAlvo.sale_price || 0)) > 0.009) {
    produto = { id: prodAlvo.id, nome: prodAlvo.name, precoAtual: Number(prodAlvo.sale_price || 0), precoNovo: preco };
  }

  return { acao: alvo ? 'atualizar' : 'criar', id, titulo, conteudo, mudou, manteve, anterior, campos, produto, modelo: resultado.modelo };
}
