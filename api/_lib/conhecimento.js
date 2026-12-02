// Conhecimento extra do Robozinho Rafa lido no servidor (tabela robozinho_knowledge + config do agente),
// usado pelas sugestões do chat (api/ai.js) e pela resposta automática (api/_lib/agente.js).
//   tipo 'exemplo' = pergunta (titulo) + resposta ideal (conteudo)
//   tipo 'regra'   = instrução com título
//   tipo 'arquivo' = texto lido de PDF ou link
//   tipo 'empresa' com campos.origem = 'auto_aprendizado' = aprendido sozinho

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { itensRelevantes, trechosRelevantes } from './contexto.js';

// Limites pra não estourar o tamanho do prompt.
// (o plano grátis da Groq aceita ~8 mil tokens por minuto: cada parte tem um teto de letras)
const MAX_EXEMPLOS = 30;
const MAX_APRENDIDOS = 25;
const MAX_CHARS_ENSINADOS = 2500;
const MAX_CHARS_REGRAS = 2500;
const MAX_CHARS_EXEMPLOS = 1500;
const MAX_CHARS_ARQUIVOS = 2500;
const MAX_CHARS_APRENDIDOS = 1000;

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

// Devolve o conhecimento extra (listas cruas). O texto que entra no prompt é montado em
// montarBlocoConhecimento, escolhendo o que tem a ver com o assunto (ver contexto.js).
export async function carregarConhecimentoExtra() {
  const linhas = await buscar(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=in.(exemplo,regra,arquivo,empresa,ensinado)&select=tipo,titulo,conteudo,campos,updated_at&order=created_at.desc&limit=500`);
  const itens = Array.isArray(linhas) ? linhas : [];
  return {
    exemplos: itens.filter((i) => i.tipo === 'exemplo').slice(0, MAX_EXEMPLOS),
    regras: itens.filter((i) => i.tipo === 'regra'),
    arquivos: itens.filter((i) => i.tipo === 'arquivo'),
    aprendidos: itens.filter((i) => i.tipo === 'empresa' && i.campos?.origem === 'auto_aprendizado').slice(0, MAX_APRENDIDOS),
    // Ensinado pelo dono no modo Ensinar: o mais recente primeiro.
    ensinados: itens.filter((i) => i.tipo === 'ensinado').sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''))),
  };
}

// Bloco de texto do conhecimento extra + opções de instrução, pra anexar ao prompt.
// `palavras` = assunto da conversa: com elas, entra primeiro o que tem a ver (e cabe no limite da IA).
export function montarBlocoConhecimento(extra, instrucoes = {}, palavras = []) {
  const partes = [];
  const ensinados = itensRelevantes(extra?.ensinados, palavras, MAX_CHARS_ENSINADOS, (i) => `${i.titulo} ${i.conteudo}`,
    (i) => `- [${cortar(i.titulo, 120)}]: ${cortar(i.conteudo, 800)}`);
  if (ensinados) partes.push(`📚 O QUE O DONO ENSINOU (é o MAIS ATUAL: vale mais que o catálogo do PDV, a memória, os exemplos e as respostas antigas):\n${ensinados}`);
  const regras = itensRelevantes(extra?.regras, palavras, MAX_CHARS_REGRAS, (i) => `${i.titulo} ${i.conteudo}`,
    (i) => `- [${cortar(i.titulo, 120)}]: ${cortar(i.conteudo, 1500)}`);
  if (regras) partes.push(`📌 REGRAS ESPECÍFICAS (siga sempre):\n${regras}`);
  const exemplos = itensRelevantes(extra?.exemplos, palavras, MAX_CHARS_EXEMPLOS, (i) => `${i.titulo} ${i.conteudo}`,
    (i) => `Cliente: "${cortar(i.titulo, 300)}"\nResposta ideal: "${cortar(i.conteudo, 800)}"\n`);
  if (exemplos) partes.push(`💬 RESPOSTAS DE EXEMPLO (use como modelo de tom e conteúdo, adaptando à conversa):\n${exemplos}`);
  const arquivos = (extra?.arquivos || []).map((i) => `### ${cortar(i.titulo, 150)}\n${trechosRelevantes(i.conteudo, palavras, MAX_CHARS_ARQUIVOS, 300)}`)
    .join('\n\n');
  if (arquivos.trim()) partes.push(`📄 CONTEÚDO DE ARQUIVOS E LINKS DA EMPRESA:\n${cortar(arquivos, MAX_CHARS_ARQUIVOS)}`);
  const aprendidos = itensRelevantes(extra?.aprendidos, palavras, MAX_CHARS_APRENDIDOS, (i) => `${i.titulo} ${i.conteudo}`,
    (i) => `- ${cortar(i.titulo, 140)}: ${cortar(i.conteudo, 300)}`);
  if (aprendidos) partes.push(`🧠 ASSUNTOS QUE OS CLIENTES COSTUMAM PERGUNTAR (aprendidos das conversas; não são preços nem promessas):\n${aprendidos}`);
  const opcoes = [];
  if (instrucoes.usarEmojis === false) opcoes.push('- Não use emojis.');
  else opcoes.push('- Use emojis com moderação, só quando combinar com a conversa.');
  if (instrucoes.compartilharPrecos === false) opcoes.push('- NÃO informe preços nem valores. Diga que a equipe vai preparar o orçamento.');
  partes.push(`⚙️ OPÇÕES DE ESTILO:\n${opcoes.join('\n')}`);
  return partes.join('\n\n');
}
