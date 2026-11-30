// Conhecimento extra do Robozinho Rafa lido no servidor (tabela robozinho_knowledge + config do agente),
// usado pelas sugestões do chat (api/ai.js) e pela resposta automática (api/_lib/agente.js).
//   tipo 'exemplo' = pergunta (titulo) + resposta ideal (conteudo)
//   tipo 'regra'   = instrução com título
//   tipo 'arquivo' = texto lido de PDF ou link
//   tipo 'empresa' com campos.origem = 'auto_aprendizado' = aprendido sozinho

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

// Limites pra não estourar o tamanho do prompt.
const MAX_EXEMPLOS = 30;
const MAX_APRENDIDOS = 25;
const MAX_CHARS_REGRAS = 5000;
const MAX_CHARS_ARQUIVOS = 8000;

async function buscar(caminho) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { headers: supabaseHeaders(), signal: AbortSignal.timeout(6000) });
    if (!r.ok) {
      console.warn('[conhecimento] consulta falhou', r.status, caminho.split('?')[0]);
      return null;
    }
    return await r.json();
  } catch (err) {
    console.warn('[conhecimento] consulta falhou:', err?.message || err);
    return null;
  }
}

// JSON salvo pela tela (whatsapp_qr_integration): memory_blocks, scripts, auto_learn_enabled, agente...
export async function carregarConfigRobozinho() {
  const linhas = await buscar(`robozinho_config?company_id=eq.${COMPANY_ID}&select=is_active,whatsapp_qr_integration`);
  const linha = Array.isArray(linhas) ? linhas[0] : null;
  return {
    ativo: linha ? linha.is_active !== false : true,
    qr: linha?.whatsapp_qr_integration || {},
  };
}

function cortar(texto, max) {
  const t = String(texto || '');
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

// Devolve os textos prontos pra entrar no prompt (cada um pode vir vazio).
export async function carregarConhecimentoExtra() {
  const linhas = await buscar(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=in.(exemplo,regra,arquivo,empresa)&select=tipo,titulo,conteudo,campos&order=created_at.desc&limit=400`);
  const itens = Array.isArray(linhas) ? linhas : [];

  const exemplos = itens.filter((i) => i.tipo === 'exemplo').slice(0, MAX_EXEMPLOS)
    .map((i) => `Cliente: "${cortar(i.titulo, 300)}"\nResposta ideal: "${cortar(i.conteudo, 800)}"`).join('\n\n');

  let regras = '';
  for (const i of itens.filter((x) => x.tipo === 'regra')) {
    const linha = `- [${cortar(i.titulo, 120)}]: ${cortar(i.conteudo, 1500)}\n`;
    if (regras.length + linha.length > MAX_CHARS_REGRAS) break;
    regras += linha;
  }

  let arquivos = '';
  for (const i of itens.filter((x) => x.tipo === 'arquivo')) {
    const restante = MAX_CHARS_ARQUIVOS - arquivos.length;
    if (restante < 300) break;
    arquivos += `### ${cortar(i.titulo, 150)}\n${cortar(i.conteudo, restante - 200)}\n\n`;
  }

  const aprendidos = itens.filter((i) => i.tipo === 'empresa' && i.campos?.origem === 'auto_aprendizado').slice(0, MAX_APRENDIDOS)
    .map((i) => `- ${cortar(i.titulo, 140)}: ${cortar(i.conteudo, 300)}`).join('\n');

  return { exemplos, regras: regras.trim(), arquivos: arquivos.trim(), aprendidos };
}

// Bloco de texto do conhecimento extra + opções de instrução, pra anexar ao prompt.
export function montarBlocoConhecimento(extra, instrucoes = {}) {
  const partes = [];
  if (extra?.regras) partes.push(`📌 REGRAS ESPECÍFICAS (siga sempre):\n${extra.regras}`);
  if (extra?.exemplos) partes.push(`💬 RESPOSTAS DE EXEMPLO (use como modelo de tom e conteúdo, adaptando à conversa):\n${extra.exemplos}`);
  if (extra?.arquivos) partes.push(`📄 CONTEÚDO DE ARQUIVOS E LINKS DA EMPRESA:\n${extra.arquivos}`);
  if (extra?.aprendidos) partes.push(`🧠 ASSUNTOS QUE OS CLIENTES COSTUMAM PERGUNTAR (aprendidos das conversas; não são preços nem promessas):\n${extra.aprendidos}`);
  const opcoes = [];
  if (instrucoes.usarEmojis === false) opcoes.push('- Não use emojis.');
  else opcoes.push('- Use emojis com moderação, só quando combinar com a conversa.');
  if (instrucoes.compartilharPrecos === false) opcoes.push('- NÃO informe preços nem valores. Diga que a equipe vai preparar o orçamento.');
  partes.push(`⚙️ OPÇÕES DE ESTILO:\n${opcoes.join('\n')}`);
  return partes.join('\n\n');
}
