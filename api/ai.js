// Endpoint combinado das funções de IA (Groq) — agrupa em UMA Serverless Function os dois
// endpoints que antes eram arquivos separados (ai/assist.js e ai/suggest-reply.js), só pra
// respeitar o limite de 12 Serverless Functions do plano Hobby da Vercel.
//
// As URLs públicas continuam EXATAMENTE as mesmas de antes — o roteamento é feito no
// vercel.json, que reescreve cada URL original pra cá com um parâmetro `rota` interno
// (o front-end não muda nada). Autenticação, variáveis de ambiente, comportamento e
// respostas de cada rota são idênticos aos arquivos originais — só o arquivo físico mudou.
//
// POST /api/ai/assist         (chega aqui como ?rota=assist)
//   headers: x-user-id: <id do usuário logado>
//   body: { text: "...", action: "correct" | "professional" | "friendly" | "funny" | "longer" | "shorter" | "simple" }
//   resposta: { text: "..." }
//
// POST /api/pix-email-check   (chega aqui como ?rota=pix-email-check) — lógica em _lib/pix-email.js
//   headers: x-user-id: <id do usuário logado>
//   body: { id: "<id em pix_pendentes>" }
//   resposta: { pago: true | false }
//
// POST /api/ai?rota=pagar-link   (PÚBLICA, sem x-user-id) — link de pagamento PIX, lógica em _lib/pagar-link.js
//   body: { acao: "registrar", token, opcaoId } -> { pendenteId, expiraEm }  |  { acao: "checar", token, pendenteId } -> { pago }
//
// POST /api/ai?rota=pix-aviso   (campainha do Google Apps Script, header x-pix-secret) — _lib/pagar-link.js
//   resposta: { ok, resolvido }
// POST /api/ai?rota=verificar-notas   (CRM, header x-user-id) — _lib/pagar-link.js
//   body: { saleId?: "<id da nota>" }  resposta: { ok, pagos, baixadas: [sale_id] }
//
// POST /api/ai?rota=enviar-agendadas   (pg_cron do Supabase a cada minuto, header x-cron-secret) — _lib/enviar-agendadas.js
//   Reserva (com trava) as mensagens de crm_scheduled_messages já vencidas e envia cada uma via /api/whatsapp-send.
//   resposta: { ok, enviadas, falhas, devolvidas }
//
// POST /api/ai?rota=push-chave|push-inscrever|push-cancelar|push-teste (CRM, x-user-id) — notificação push, _lib/push.js
// POST /api/ai?rota=agente-simular   (CRM, x-user-id) — simulador do Agente de IA (não envia nada), _lib/agente.js
// POST /api/ai?rota=regras-etapa   (CRM, x-user-id) — roda as regras das etapas na hora, _lib/regras-etapa.js
// POST /api/ai?rota=conversa-fechar   (CRM, x-user-id) — "Fechar conversa" no chat, _lib/conversa.js
// POST /api/ai?rota=conhecimento-arquivo   (CRM, x-user-id) — lê PDF/link pro conhecimento do Robozinho
// POST /api/consumo-nuvem   (chega aqui como ?rota=consumo-nuvem, CRM, x-user-id) — painel de
//   consumo Vercel + Supabase (Integrações → Conexões), lógica em _lib/consumo-nuvem.js
// POST /api/ai/suggest-reply  (chega aqui como ?rota=suggest-reply)
//   headers: x-user-id: <id do usuário logado>
//   body: { clientMessage: "...", history: [{ direction: "incoming"|"outgoing", text: "..." }], clientName?: "..." }
//   resposta: { suggestions: ["...", "...", "..."] }

import { exigirUsuarioAutorizado } from './_lib/auth.js';
import { gerarTextoGroq, chaveGroqTexto, ERRO_SEM_CHAVE } from './_lib/groq-chat.js';
import { carregarConhecimentoExtra, carregarConfigRobozinho, montarBlocoConhecimento } from './_lib/conhecimento.js';
import { historicoCompras } from './_lib/historico-compras.js';
import { buscarReferencias, montarBlocoReferencias, palavrasDoAssunto } from './_lib/referencias.js';
import { trechosRelevantes, selecionarItens, ultimasLetras } from './_lib/contexto.js';

// Relógio (enviar-agendadas) agora também confere PIX: folga além dos 10 s padrão (igual ao webhook).
export const config = { maxDuration: 60 };

// IA de texto: Groq (api/_lib/groq-chat.js), com troca automática de modelo se um falhar.

// --- rota=assist (ex api/ai/assist.js) ---
// Campo de mensagem é curto (chat de WhatsApp); 4000 caracteres é folgado pra qualquer
// mensagem real e evita mandar texto gigante sem necessidade pra IA.
const ASSIST_MAX_CHARS = 4000;

const ASSIST_INSTRUCOES = {
  correct: 'Corrija ortografia, gramática e pontuação.',
  professional: 'Deixe profissional e adequado para atendimento comercial.',
  friendly: 'Deixe cordial, natural e amigável.',
  funny: 'Deixe leve e descontraído, sem perder o profissionalismo.',
  longer: 'Desenvolva um pouco mais, sem inventar informações.',
  shorter: 'Reduza mantendo as informações essenciais.',
  simple: 'Use linguagem mais simples e clara.',
};

const ASSIST_REGRA_BASE = 'Transforme o texto mantendo exatamente sua intenção e todas as informações existentes. '
  + 'Não invente informações. Não altere nomes, valores, datas, horários, links, telefones, endereços ou códigos. '
  + 'Retorne somente o texto final.';

async function handleAssist(req, res) {
  if (!chaveGroqTexto()) {
    res.status(500).json({ error: ERRO_SEM_CHAVE });
    return;
  }

  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const text = String(req.body?.text || '').trim();
  const action = String(req.body?.action || '');

  if (!text) {
    res.status(400).json({ error: 'Texto vazio.' });
    return;
  }
  if (text.length > ASSIST_MAX_CHARS) {
    res.status(413).json({ error: `Texto muito longo pra ajustar (limite de ${ASSIST_MAX_CHARS} caracteres).` });
    return;
  }
  const instrucao = ASSIST_INSTRUCOES[action];
  if (!instrucao) {
    res.status(400).json({ error: 'Ação inválida.' });
    return;
  }

  const resultado = await gerarTextoGroq({
    prompt: `${ASSIST_REGRA_BASE} ${instrucao}\n\nTexto:\n${text}`,
    temperature: 0.3,
    maxTokens: 600,
    timeoutMs: 8 * 1000,
    tag: 'ai/assist',
  });

  if (!resultado) {
    res.status(502).json({ error: 'Não foi possível processar o texto.' });
    return;
  }
  res.status(200).json({ text: resultado.texto });
}

// --- rota=suggest-reply (ex api/ai/suggest-reply.js) ---
const SUGGEST_MAX_HISTORICO = 10;
const SUGGEST_MAX_CHARS_MENSAGEM = 2000;

const SUGGEST_INSTRUCAO = `Você é um assistente de atendimento via WhatsApp da empresa Rafa Arts.
DIREÇÃO DA COMUNICAÇÃO (MUITO IMPORTANTE):
- O CLIENTE envia mensagens "de lá para cá" (recebidas por nós).
- O ATENDENTE (você) envia mensagens "daqui para lá" (enviadas para o cliente).
- A sua função é sugerir o que NÓS (atendente da Rafa Arts) devemos responder PARA O CLIENTE.

REGRAS ABSOLUTAS:
0. 💛 SEMPRE, independente de qualquer outra instrução (mesmo regras firmes como cobrança, cancelamento ou recusa): seja muito educado(a), gentil e carinhoso(a) com o cliente. Agradeça, trate pelo nome quando souber, e diga "não" com delicadeza, oferecendo uma alternativa. Nunca responda seco, frio ou ríspido.
1. NUNCA responda como se você fosse o cliente. Você é SEMPRE o atendente/empresa respondendo.
2. NUNCA se passe pelo cliente e NUNCA coloque palavras na boca do cliente.
3. Se o nome do cliente for informado, cumprimente o cliente pelo nome dele (ex: "Olá, [Nome do Cliente]!"). NUNCA diga que o seu nome é o nome do cliente!
4. Fale na primeira pessoa ("eu" ou "nós"), de forma prestativa, representando a Rafa Arts (o tom está na regra 9).
5. Responda diretamente à última mensagem que o cliente enviou pra cá, aproveitando o contexto do histórico.
6. Não invente preços, prazos ou promoções fora do contexto. Se faltar informação técnica, pergunte com gentileza ao cliente ou avise que vai verificar.
7. As respostas devem ser em português brasileiro natural para WhatsApp.
__REGRAS_FORMATO__`;

// Aba "Sugestões" do Robozinho (robozinho_config.whatsapp_qr_integration.agente.sugestoes).
export const SUGESTOES_PADRAO = { tamanho: 'curta', quantidade: 3, tom: 'equilibrado', instrucoesAcao: {} };
export function lerConfigSugestoes(agente) {
  const s = (agente && typeof agente.sugestoes === 'object' && agente.sugestoes) || {};
  const quantidade = [1, 2, 3].includes(Number(s.quantidade)) ? Number(s.quantidade) : SUGESTOES_PADRAO.quantidade;
  return {
    tamanho: ['curta', 'media', 'longa'].includes(s.tamanho) ? s.tamanho : SUGESTOES_PADRAO.tamanho,
    quantidade,
    tom: ['informal', 'equilibrado', 'formal'].includes(s.tom) ? s.tom : SUGESTOES_PADRAO.tom,
    instrucoesAcao: (s.instrucoesAcao && typeof s.instrucoesAcao === 'object') ? s.instrucoesAcao : {},
  };
}
const TAMANHOS = {
  curta: 'TAMANHO: CURTA — no máximo 1 ou 2 frases curtas, como uma pessoa digitando rápido no WhatsApp. Sem listas, sem repetir condições que o cliente não perguntou.',
  media: 'TAMANHO: MÉDIA — até 3 ou 4 frases. Direto ao ponto.',
  longa: 'TAMANHO: LONGA — pode detalhar (até um parágrafo), quando o assunto pedir.',
};
const TONS = {
  informal: 'TOM: informal e próximo, como conversa entre conhecidos (sem gírias pesadas).',
  equilibrado: 'TOM: cordial e natural, nem formal demais nem informal demais.',
  formal: 'TOM: formal e profissional.',
};
const ESTILOS_OPCOES = ['Direta e cordial', 'Comercial e resolutiva', 'Mais consultiva ou com uma pergunta para dar continuidade'];
function regrasFormato(cfg) {
  const n = cfg.quantidade;
  const opcoes = ESTILOS_OPCOES.slice(0, n).map((e, i) => `   - Opção ${i + 1}: ${e}.`).join('\n');
  const exemplo = JSON.stringify({ suggestions: Array.from({ length: n }, () => '...') });
  return `8. ${TAMANHOS[cfg.tamanho]}
9. ${TONS[cfg.tom]}
10. Gere exatamente ${n} ${n === 1 ? 'opção' : 'opções'} de resposta para o atendente escolher:
${opcoes}
11. Responda SOMENTE em JSON, no formato exato: ${exemplo}`;
}

// Padrão de cada botão (o mesmo texto aparece como exemplo na aba Sugestões: src/lib/robozinhoAgente.ts).
// Personalizado na aba, o texto de lá vale no lugar deste.
const SUGGEST_ACTION_INSTRUCTIONS = {
  followup: `🎯 FOCO OBRIGATÓRIO DESTA AÇÃO: FOLLOW-UP / RETOMADA DE CONTATO
Retome o contato de forma atenciosa. Pergunte se o cliente pôde avaliar o orçamento ou se ficou alguma dúvida. Ofereça ajustar tamanho/quantidade ou confirmar o pedido com sinal de 50%.`,

  quote: `🎯 FOCO OBRIGATÓRIO DESTA AÇÃO: ORÇAMENTO E VALORES
Apresente os valores e o que está incluso com clareza. Lembre a entrada de 50% via PIX para começar a produção e convide o cliente a confirmar ou mandar a arte/medidas.`,

  thanks: `🎯 FOCO OBRIGATÓRIO DESTA AÇÃO: AGRADECIMENTO & PÓS-VENDA
Agradeça pela confiança, pergunte se ficou satisfeito com o resultado e se coloque à disposição para os próximos pedidos.`,

  general: `🎯 FOCO OBRIGATÓRIO DESTA AÇÃO: RESPOSTA GERAL
Responda direto à última mensagem do cliente, com informações objetivas (prazo, arte, acabamento, localização ou pagamento).`
};

export function montarPromptSuggest({ clientMessage, history, clientName, attendantName, memoryBlocks, products, companyInfo, positiveScript, negativeScript, action, blocoExtra, cfg = lerConfigSugestoes(null) }) {
  // Instrução do botão: a escrita na aba Sugestões vale no lugar da padrão.
  const acaoPersonalizada = String(cfg.instrucoesAcao?.[action] || '').trim();
  const acaoInstrucao = acaoPersonalizada
    ? `🎯 FOCO OBRIGATÓRIO DESTA AÇÃO:\n${acaoPersonalizada}`
    : (SUGGEST_ACTION_INSTRUCTIONS[action] || SUGGEST_ACTION_INSTRUCTIONS.general);
  const historicoTexto = (history || [])
    .slice(-SUGGEST_MAX_HISTORICO)
    .map((m) => {
      const label = m.direction === 'incoming' 
        ? `[Cliente enviou pra cá]:` 
        : `[Você/Atendente enviou pra lá]:`;
      return `${label} ${String(m.text || '').slice(0, SUGGEST_MAX_CHARS_MENSAGEM)}`;
    })
    .join('\n');

  // Formata os blocos de memória aprendidos
  const memoriaTexto = Array.isArray(memoryBlocks) && memoryBlocks.length > 0
    ? memoryBlocks
        .slice(0, 15)
        .map((b) => `- [${b.title}]: ${b.content}`)
        .join('\n')
    : '(Nenhum bloco de memória específico cadastrado)';

  // Formata os produtos do catálogo do PDV
  const produtosTexto = Array.isArray(products) && products.length > 0
    ? products
        .slice(0, 25)
        .map((p) => `- ${p.name}: R$ ${Number(p.price || 0).toFixed(2).replace('.', ',')}${p.stock > 0 ? ` (Estoque: ${p.stock})` : ''}`)
        .join('\n')
    : '(Consulte itens diretamente na conversa)';

  const infoEmpresaTexto = (companyInfo || '').trim() || 'Rafa Arts — Comunicação Visual, Gráfica e Personalizados.';
  const scriptPositivoTexto = (positiveScript || '').trim() || 'Seja cordial, prestativo e comercial. Valorize os acabamentos premium e convide o cliente a enviar arte ou medidas.';
  const scriptNegativoTexto = (negativeScript || '').trim() || 'NUNCA prometa prazos de entrega urgentes sem falar com a produção. NUNCA dê descontos não autorizados. NUNCA diga apenas "não fazemos".';

  return `${SUGGEST_INSTRUCAO.replace('__REGRAS_FORMATO__', regrasFormato(cfg))}

PAPÉIS NO ATENDIMENTO:
- Quem está respondendo agora (Daqui pra lá): ${attendantName || 'Atendente'} (Rafa Arts)
- Destinatário da resposta: ${clientName || 'Cliente'}

${acaoInstrucao}

🏢 INFORMAÇÕES & REGRAS OFICIAIS DA EMPRESA:
${infoEmpresaTexto}

✅ SCRIPT POSITIVO (DIRETRIZES DE OURO — O QUE VOCÊ DEVE FALAR E ENFATIZAR):
${scriptPositivoTexto}

⛔ SCRIPT NEGATIVO (TRAVAS & PROIBIÇÕES ABSOLUTAS — O QUE VOCÊ NUNCA DEVE DIZER OU PROMETER):
${scriptNegativoTexto}

BASE DE MEMÓRIA & CONHECIMENTO DO ROBOZINHO (Informações aprendidas e orçamentos salvos da empresa):
${memoriaTexto}

CATÁLOGO DE PRODUTOS & SERVIÇOS DO PDV (Valores oficiais de tabela):
${produtosTexto}

${blocoExtra || ''}

HISTÓRICO RECENTE DA CONVERSA:
${ultimasLetras(historicoTexto, 2500) || '(Sem mensagens anteriores)'}

ÚLTIMA MENSAGEM DO CLIENTE (O cliente enviou isso pra cá e está aguardando sua resposta):
"${clientMessage}"

IMPORTANTE: 
1. Respeite RIGOROSAMENTE o Script Negativo (não cometa nenhuma das proibições listadas).
2. Siga as orientações do Script Positivo e as Informações da Empresa.
3. Se a pergunta do cliente envolver produtos, serviços, orçamentos (ex: capacetes, cartões, banners, lonas, adesivos) ou dados da empresa (ex: horários, pagamentos, sinal de 50%), CONSULTE a Base de Memória e o Catálogo acima e já forneça os valores e condições corretos!
4. Certifique-se de que ${cfg.quantidade === 1 ? 'a sugestão atenda' : `as ${cfg.quantidade} sugestões atendam`} diretamente ao FOCO OBRIGATÓRIO DESTA AÇÃO especificado acima, sem passar do TAMANHO pedido (o foco diz o assunto, não obriga a falar de tudo de uma vez).

Gere ${cfg.quantidade === 1 ? 'a sugestão' : `as ${cfg.quantidade} sugestões`} de resposta que VOCÊ (atendente) vai enviar PARA O CLIENTE:`;
}

function extrairSugestoes(texto, max = 3) {
  if (!texto) return null;
  const limpo = texto.replace(/```json/gi, '').replace(/```/g, '').trim();
  try {
    const json = JSON.parse(limpo);
    const suggestions = Array.isArray(json?.suggestions)
      ? json.suggestions.filter((s) => typeof s === 'string' && s.trim())
      : null;
    if (suggestions && suggestions.length > 0) return suggestions.slice(0, max);
  } catch {
    // continua para regex
  }

  const match = limpo.match(/"suggestions"\s*:\s*\[([\s\S]*?)\]/);
  if (match) {
    try {
      const parsed = JSON.parse(`[${match[1]}]`);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(String).filter((s) => s.trim()).slice(0, max);
      }
    } catch {
      // continua para fallback de linhas
    }
  }

  // Fallback caso venha em formato de lista: 1. ... 2. ... 3. ...
  const linhas = limpo
    .split('\n')
    .map((l) => l.replace(/^(\d+[\.\-\)]|\-|\*)\s*/, '').trim())
    .filter((l) => l.length > 5 && !l.toLowerCase().startsWith('sugest'));

  if (linhas.length >= Math.min(2, max)) {
    return linhas.slice(0, max);
  }

  return null;
}

async function handleSuggestReply(req, res) {
  if (!chaveGroqTexto()) {
    res.status(500).json({ error: ERRO_SEM_CHAVE });
    return;
  }

  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const clientMessage = String(req.body?.clientMessage || '').trim().slice(0, SUGGEST_MAX_CHARS_MENSAGEM);
  const history = Array.isArray(req.body?.history) ? req.body.history : [];
  const clientName = String(req.body?.clientName || '').trim().slice(0, 100);
  const attendantName = String(req.body?.attendantName || '').trim().slice(0, 100);
  const memoryBlocks = Array.isArray(req.body?.memoryBlocks) ? req.body.memoryBlocks : [];
  const products = Array.isArray(req.body?.products) ? req.body.products : [];
  const companyInfo = String(req.body?.companyInfo || '').slice(0, 3000);
  const positiveScript = String(req.body?.positiveScript || '').slice(0, 3000);
  const negativeScript = String(req.body?.negativeScript || '').slice(0, 3000);
  const action = String(req.body?.action || 'general').trim().toLowerCase();

  if (!clientMessage) {
    res.status(400).json({ error: 'Mensagem do cliente vazia.' });
    return;
  }

  // Conhecimento extra (respostas de exemplo, regras, arquivos, aprendidos) e opções de estilo da aba
  // Instruções — lidos aqui no servidor. Se a consulta falhar, segue só com o que veio do navegador.
  const clientPhone = String(req.body?.clientPhone || '').replace(/\D/g, '').slice(0, 20);
  const [extra, configRobo, compras] = await Promise.all([carregarConhecimentoExtra(), carregarConfigRobozinho(), clientPhone ? historicoCompras(clientPhone) : Promise.resolve('')]);
  const instrucoesRobo = configRobo.qr?.agente?.instrucoes || {};
  const cfg = lerConfigSugestoes(configRobo.qr?.agente);
  // O que a loja respondeu recentemente sobre o mesmo assunto em OUTRAS conversas (preço praticado hoje etc.).
  const textosCliente = [clientMessage, ...history.filter((m) => m?.direction === 'incoming' && m?.text).map((m) => String(m.text)).reverse().slice(0, 3)];
  // Só o que tem a ver com o assunto entra no pedido à IA (limite de tokens da Groq) — ver _lib/contexto.js.
  const palavras = palavrasDoAssunto(textosCliente, 6);
  const infoEmpresa = trechosRelevantes(configRobo.qr?.company_info || companyInfo, palavras, 3500);
  const memoriaEnxuta = selecionarItens(memoryBlocks, palavras, 2000, (b) => `${b?.title || ''} ${b?.content || ''}`);
  const produtosEnxutos = selecionarItens(products, palavras, 1200, (p) => String(p?.name || ''), (p) => String(p?.name || '').length + 20);
  const referencias = instrucoesRobo.consultarRespostasRecentes === false ? '' : montarBlocoReferencias(await buscarReferencias(textosCliente, clientPhone).catch(() => []));
  const blocoExtra = montarBlocoConhecimento(extra, instrucoesRobo, palavras)
    + (compras ? `\n\n🧾 HISTÓRICO DE COMPRAS DESTE CLIENTE NO PDV (use pra contextualizar: o que já comprou, pedido em produção, valor em aberto; não invente nada além disso):\n${compras}` : '')
    + (referencias ? `\n\n${referencias}` : '');
  // Sugestões funcionam sempre (independentes da chave geral e da resposta automática).

  let suggestions = null;
  const resultado = await gerarTextoGroq({
    prompt: montarPromptSuggest({ clientMessage, history, clientName, attendantName, memoryBlocks: memoriaEnxuta, products: produtosEnxutos, companyInfo: infoEmpresa, positiveScript, negativeScript, action, blocoExtra, cfg }),
    temperature: 0.6,
    maxTokens: cfg.tamanho === 'longa' ? 900 : 700,
    json: true,
    timeoutMs: 10 * 1000,
    tag: 'ai/suggest-reply',
    validar: (texto) => {
      suggestions = extrairSugestoes(texto, cfg.quantidade);
      return Boolean(suggestions && suggestions.length > 0);
    },
  });

  if (!resultado || !suggestions) {
    res.status(502).json({ error: 'Não foi possível gerar as sugestões agora.' });
    return;
  }
  res.status(200).json({ suggestions, modelo: resultado.modelo });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const rota = String(req.query?.rota || '');
  if (rota === 'pix-email-check') {
    // Carregamento dinâmico: imapflow/mailparser só entram na memória nessa rota, sem pesar as de IA.
    const { handlePixEmailCheck } = await import('./_lib/pix-email.js');
    await handlePixEmailCheck(req, res);
    return;
  }
  if (rota === 'cupom-pagamento') {
    // Cupom em imagem do PIX confirmado pelo navegador (QR Code) — lógica em _lib/pagar-link.js
    if (!(await exigirUsuarioAutorizado(req, res))) return;
    const { handleCupomPagamento } = await import('./_lib/pagar-link.js');
    await handleCupomPagamento(req, res, req.headers['x-user-id']);
    return;
  }
  if (rota === 'pagar-link') {
    // Rota PÚBLICA do link de pagamento PIX (/pagar/:token) — lógica em _lib/pagar-link.js
    const { handlePagarLink } = await import('./_lib/pagar-link.js');
    await handlePagarLink(req, res);
    return;
  }
  if (rota === 'pix-aviso') {
    // "Campainha" do Google Apps Script quando chega e-mail novo do Nubank (segredo x-pix-secret) — _lib/pagar-link.js
    const { handlePixAviso } = await import('./_lib/pagar-link.js');
    await handlePixAviso(req, res);
    return;
  }
  if (rota === 'verificar-notas') {
    // Conferência de links ativos pedida pelo CRM (x-user-id) — _lib/pagar-link.js
    const { handleVerificarNotas } = await import('./_lib/pagar-link.js');
    await handleVerificarNotas(req, res);
    return;
  }
  if (rota === 'enviar-agendadas') {
    // PIX (link de pagamento e card): confere o e-mail do Nubank a cada minuto enquanto houver pendência aberta.
    // Antes dependia só da "campainha" do Google Apps Script ou do CRM/página do cliente aberta -- demorava.
    if (String(req.headers['x-cron-secret'] || '').trim()) {
      const { conferirPagamentosRelogio } = await import('./_lib/pagar-link.js');
      await conferirPagamentosRelogio();
    }
    // Status em lotes: entrega o próximo lote (um por minuto) — _lib/status-fila.js
    try { const { processarStatusAgendados } = await import('./_lib/status-agenda.js'); await processarStatusAgendados(); }
    catch (err) { console.warn('[enviar-agendadas] status agendados:', err?.message || err); }
    try { const { processarFilaStatus } = await import('./_lib/status-fila.js'); await processarFilaStatus(); }
    catch (e) { console.warn('[enviar-agendadas] fila de status:', e?.message || e); }
    // Tarefas na hora marcada: notificação push para todos (o toque abre a conversa na aba Tarefas).
    try { const { avisarTarefasVencidas } = await import('./_lib/avisar-tarefas.js'); await avisarTarefasVencidas(); }
    catch (e) { console.warn('[enviar-agendadas] avisar tarefas:', e?.message || e); }
    // Agente de IA: acompanhamento depois de 23h (só faz algo se estiver ligado). Antes do envio das agendadas.
    const { enviarAcompanhamentos } = await import('./_lib/agente.js');
    await enviarAcompanhamentos();
    // Regras das etapas do funil (lead movido/criado numa etapa com regra) — _lib/regras-etapa.js
    const { processarRegrasEtapa } = await import('./_lib/regras-etapa.js');
    await processarRegrasEtapa({ limite: 8, tempoMs: 4000 });
    // Bots: retoma pausas longas, "sem resposta" e espera por horário.
    const { retomarBotsVencidos } = await import('./_lib/bots.js');
    await retomarBotsVencidos();
    // Envio das mensagens agendadas feito pelo servidor (chamado pelo pg_cron, header x-cron-secret) — _lib/enviar-agendadas.js
    const { handleEnviarAgendadas } = await import('./_lib/enviar-agendadas.js');
    await handleEnviarAgendadas(req, res);
    return;
  }
  if (rota === 'bot-iniciar') {
    // Botão "Iniciar bot" no chat (x-user-id): { phone, botId, nome }
    const { exigirUsuarioAutorizado: exigir } = await import('./_lib/auth.js');
    if (!(await exigir(req, res))) return;
    try {
      const { iniciarBotManual } = await import('./_lib/bots.js');
      await iniciarBotManual({ phone: req.body?.phone, botId: req.body?.botId, nome: req.body?.nome, atendenteId: req.headers['x-user-id'] || null });
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(err?.status || 500).json({ error: err?.status ? err.message : 'Não foi possível iniciar o bot.' });
    }
    return;
  }
  if (rota.startsWith('push-')) {
    // Notificação push (CRM fechado) — _lib/push.js. Todas pedem usuário do CRM (x-user-id).
    const { exigirUsuarioAutorizado: exigir } = await import('./_lib/auth.js');
    if (!(await exigir(req, res))) return;
    const push = await import('./_lib/push.js');
    try {
      if (rota === 'push-chave') { res.status(200).json({ chave: push.chavePublicaPush(), configurado: push.pushConfigurado() }); return; }
      if (rota === 'push-inscrever') {
        await push.salvarInscricao({ inscricao: req.body?.inscricao, userId: req.headers['x-user-id'], userNome: req.body?.userNome, podeVerMensagens: req.body?.podeVerMensagens, ehAdmin: req.body?.ehAdmin, aparelho: req.body?.aparelho });
        res.status(200).json({ ok: true }); return;
      }
      if (rota === 'push-cancelar') { await push.removerInscricao(req.body?.endpoint); res.status(200).json({ ok: true }); return; }
      if (rota === 'push-teste') {
        const n = await push.enviarPush({ titulo: '🔔 Teste do Rafa Arts CRM', corpo: 'As notificações estão funcionando neste aparelho.', tag: 'teste', tipo: 'teste', soQuemVeMensagens: false, apenasEndpoint: req.body?.endpoint || null });
        res.status(200).json({ ok: n > 0, enviados: n }); return;
      }
      res.status(404).json({ error: 'rota de push desconhecida' });
    } catch (err) {
      console.error('[push]', err?.message || err);
      res.status(err?.status || 500).json({ error: err?.status ? err.message : 'Falha na notificação push.' });
    }
    return;
  }
  if (rota === 'robozinho-ensinar') {
    // Modo Ensinar do Testar Robozinho (x-user-id): { texto, autor, pendente } — atualiza o conhecimento por assunto.
    const { exigirUsuarioAutorizado: exigir } = await import('./_lib/auth.js');
    if (!(await exigir(req, res))) return;
    try {
      const { ensinarNovidade } = await import('./_lib/ensinar.js');
      const r = await ensinarNovidade({ texto: String(req.body?.texto || '').slice(0, 2000), autor: String(req.body?.autor || '').slice(0, 80) || 'Dono', pendente: req.body?.pendente || null });
      res.status(200).json(r);
    } catch (err) {
      console.error('[robozinho-ensinar]', err?.message || err);
      res.status(err?.status || 500).json({ error: err?.status ? err.message : 'Não foi possível atualizar o conhecimento agora.' });
    }
    return;
  }
  if (rota === 'agente-simular') {
    // Simulador do Agente de IA (x-user-id): { conversa, mensagem, nome, fechado } — não envia nada.
    const { exigirUsuarioAutorizado: exigir } = await import('./_lib/auth.js');
    if (!(await exigir(req, res))) return;
    try {
      const { simularAgente } = await import('./_lib/agente.js');
      const r = await simularAgente({ conversa: req.body?.conversa, mensagem: req.body?.mensagem, nome: req.body?.nome, fechado: req.body?.fechado === true });
      res.status(200).json(r);
    } catch (err) {
      console.error('[agente-simular]', err?.message || err);
      res.status(err?.status || 500).json({ error: err?.status ? err.message : 'Não foi possível simular agora.' });
    }
    return;
  }
  if (rota === 'regras-etapa') {
    // O CRM avisa logo depois de mover/criar um lead: roda a fila das regras das etapas na hora (x-user-id).
    const { exigirUsuarioAutorizado: exigir } = await import('./_lib/auth.js');
    if (!(await exigir(req, res))) return;
    const { processarRegrasEtapa } = await import('./_lib/regras-etapa.js');
    const feitos = await processarRegrasEtapa({ limite: 10, tempoMs: 7000 });
    res.status(200).json({ ok: true, feitos });
    return;
  }
  if (rota === 'conversa-fechar') {
    // Botão "Fechar conversa" no chat (x-user-id): { phone } — lógica em _lib/conversa.js
    const { exigirUsuarioAutorizado: exigir } = await import('./_lib/auth.js');
    if (!(await exigir(req, res))) return;
    try {
      const { fecharConversa } = await import('./_lib/conversa.js');
      await fecharConversa(req.body?.phone);
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('[conversa-fechar]', err?.message || err);
      res.status(500).json({ error: 'Não foi possível fechar a conversa.' });
    }
    return;
  }
  if (rota === 'conhecimento-arquivo') {
    // Robozinho: lê o texto de um PDF ou link e guarda no conhecimento (x-user-id) — _lib/conhecimento-arquivo.js
    const { handleConhecimentoArquivo } = await import('./_lib/conhecimento-arquivo.js');
    await handleConhecimentoArquivo(req, res);
    return;
  }
  if (rota === 'consumo-nuvem') {
    // Painel de consumo Vercel + Supabase (x-user-id; a checagem é feita dentro do handler) — _lib/consumo-nuvem.js
    const { handleConsumoNuvem } = await import('./_lib/consumo-nuvem.js');
    await handleConsumoNuvem(req, res);
    return;
  }
  if (rota === 'suggest-reply') {
    await handleSuggestReply(req, res);
    return;
  }
  // default / rota === 'assist'
  await handleAssist(req, res);
}
