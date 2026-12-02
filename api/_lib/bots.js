// Executor dos Bots (Integrações → Bots). Mesma estrutura de src/lib/bots.ts.
//
//   bot    = robozinho_knowledge tipo 'bot'        (campos: ativo, gatilhos, inicio, passos, lancados, concluidos)
//   sessão = robozinho_knowledge tipo 'bot_sessao' (titulo = telefone; campos: botId, passo, esperando, vars)
//
// Entradas:
//   processarMensagemBots()  — webhook, a cada mensagem recebida. Devolve true se um bot cuidou da conversa
//                              (aí o Agente de IA não responde por cima).
//   retomarBotsVencidos()    — cron de 1 em 1 minuto (pausas longas, "sem resposta", horário).
//   iniciarBotManual()       — botão "Iniciar bot" no chat.
// Nunca derruba o webhook: erros só vão pro log.

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders, EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME } from './whatsapp-config.js';
import { gerarTextoGroq } from './groq-chat.js';
import { lerEstado, gravarEstado, agoraLocal, marcarOrigemPorId } from './agente.js';
import { carregarContexto, preencherVariaveis } from './variaveis.js';
import { fecharConversa } from './conversa.js';

const MAX_PASSOS_POR_RODADA = 40;      // proteção contra laço infinito no desenho
const PAUSA_EM_LINHA_MAX_S = 10;       // pausas curtas rodam na hora; maiores ficam pro cron
const NOVA_CONVERSA_HORAS = 24;        // "nova conversa" = cliente sem mandar mensagem há 24h

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[bots] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

const normalizar = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

async function botsAtivos() {
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.bot&campos->>ativo=eq.true&select=id,titulo,campos&order=created_at.asc`);
  return (linhas || []).map((r) => ({ id: r.id, nome: r.titulo, ...r.campos }));
}
async function lerBot(id) {
  const linhas = await rest(`robozinho_knowledge?id=eq.${id}&tipo=eq.bot&select=id,titulo,campos`);
  const r = linhas?.[0];
  return r ? { id: r.id, nome: r.titulo, ...r.campos } : null;
}
async function contar(bot, campo) {
  try {
    const linhas = await rest(`robozinho_knowledge?id=eq.${bot.id}&select=campos`);
    const campos = linhas?.[0]?.campos || {};
    await rest(`robozinho_knowledge?id=eq.${bot.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos: { ...campos, [campo]: (Number(campos[campo]) || 0) + 1 } }) });
  } catch (err) { console.warn('[bots] contador:', err?.message); }
}

// ---------- sessão ----------
// Vários bots podem rodar ao mesmo tempo na mesma conversa: uma sessão por bot.
async function lerSessoes(phone) {
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.bot_sessao&titulo=eq.${encodeURIComponent(phone)}&select=id,campos&order=created_at.asc&limit=10`);
  return linhas || [];
}
async function gravarSessao(phone, sessao, camposNovos) {
  // Pilha de retorno ("Iniciar outro bot" → Próximo), início e "viaBot" passam de uma gravação pra outra.
  const ant = sessao?.campos || {};
  const campos = { pilha: ant.pilha, iniciadaEm: ant.iniciadaEm, viaBot: ant.viaBot, ...camposNovos };
  const agora = new Date().toISOString();
  if (sessao?.id) {
    await rest(`robozinho_knowledge?id=eq.${sessao.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos, updated_at: agora }) });
    return { id: sessao.id, campos };
  }
  const r = await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'bot_sessao', titulo: phone, conteudo: '', campos, status: 'approved', updated_at: agora, created_by_name: 'Bots' }) });
  return { id: r?.[0]?.id, campos };
}
async function encerrarSessao(sessao) {
  if (sessao?.id) await rest(`robozinho_knowledge?id=eq.${sessao.id}`, { method: 'DELETE' }).catch(() => null);
}
// Bot só roda se estiver ATIVO. Exceção: bot chamado por outro bot ("Iniciar outro bot" / "Finalizar e
// iniciar outro bot") — quem foi ligado é o bot de origem, então o chamado roda mesmo desligado.
const podeRodar = (bot, sessao) => !!bot && (bot.ativo === true || sessao?.campos?.viaBot === true);

// ---------- envio (Evolution) ----------
async function evolution(rota, corpo) {
  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY) throw new Error('[bots] Evolution não configurada');
  const r = await fetch(`${EVOLUTION_API_URL}/message/${rota}/${INSTANCE_NAME}`, {
    method: 'POST', headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(40000),
  });
  if (!r.ok) throw new Error(`[bots] ${rota} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j = await r.json().catch(() => null);
  return j?.key?.id || null;
}
const MIME = { imagem: 'image', video: 'video', arquivo: 'document' };

// O WhatsApp só mostra a foto se o tipo vier certo. Arquivos .jfif/.jpe (JPEG com outro nome) iam como
// tipo desconhecido: aparecia no CRM, mas o celular do cliente não exibia. Aqui o tipo e o nome são
// normalizados pela extensão (jfif → image/jpeg + .jpg).
const MIME_POR_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', jpe: 'image/jpeg', pjpeg: 'image/jpeg',
  png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', '3gp': 'video/3gpp', mov: 'video/quicktime',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip',
};
export function tipoDoArquivo(midia) {
  const ext = String(midia?.url || '').split('?')[0].split('.').pop().toLowerCase();
  let mimetype = MIME_POR_EXT[ext];
  if (!mimetype) mimetype = midia?.tipo === 'imagem' ? 'image/jpeg' : midia?.tipo === 'video' ? 'video/mp4' : 'application/octet-stream';
  const extFinal = mimetype === 'image/jpeg' ? 'jpg' : ext || 'bin';
  const base = String(midia?.nome || 'arquivo').replace(/\.[^.]+$/, '') || 'arquivo';
  return { mimetype, fileName: `${base}.${extFinal}` };
}

// Mensagens rápidas (Integrações → Mensagens rápidas): o passo guarda só o ID e, na hora de enviar,
// usa o texto e a imagem ATUAIS dela — sem copiar arquivo. Mudou a mensagem rápida, o bot já usa a nova.
async function lerMensagensRapidas() {
  try {
    const cfg = await rest(`configuracoes?company_id=eq.${COMPANY_ID}&select=quick_replies&limit=1`);
    const a = cfg?.[0]?.quick_replies;
    if (Array.isArray(a) && a.length) return a;
  } catch { /* tenta a outra fonte */ }
  try {
    const rc = await rest(`robozinho_config?company_id=eq.${COMPANY_ID}&select=whatsapp_qr_integration&limit=1`);
    const b = rc?.[0]?.whatsapp_qr_integration?.quick_replies;
    if (Array.isArray(b)) return b;
  } catch { /* sem mensagens rápidas */ }
  return [];
}
async function aplicarMensagemRapida(dados) {
  if (!dados?.rapida?.id) return dados;
  const qr = (await lerMensagensRapidas()).find((q) => q.id === dados.rapida.id);
  if (!qr) { console.warn(`[bots] mensagem rápida ${dados.rapida.id} não existe mais — passo enviado sem ela.`); return dados; }
  const extra = String(dados.texto || '').trim();
  return {
    ...dados,
    texto: [qr.text || '', extra].filter(Boolean).join('\n\n'),
    midia: dados.midia?.url ? dados.midia : (qr.imageUrl ? { tipo: 'imagem', url: qr.imageUrl, nome: `${qr.title || 'imagem'}.jpg` } : null),
  };
}

async function enviarMensagem(phone, dadosPasso, vars, estadoAgente, por = 'Bot') {
  const dados = await aplicarMensagemRapida(dadosPasso);
  const numero = `${phone}@s.whatsapp.net`;
  // Variáveis {nome}, {data}, {valor}... (api/_lib/variaveis.js). Só busca dados do lead se o texto usar alguma.
  const ctx = String(dados.texto || '').includes('{') ? await carregarContexto(phone, vars).catch(() => ({})) : {};
  const texto = preencherVariaveis(dados.texto || '', vars, ctx);
  // Marca como texto do robô ANTES de enviar (o eco no webhook não pode parecer atendente pro Agente de IA).
  // `por` = quem aparece no chat ('Bot: NOME'); o webhook usa isso para o ícone de Bot.
  const marca = { t: texto.trim().slice(0, 500), em: new Date().toISOString(), por };
  estadoAgente = await gravarEstado(phone, estadoAgente, { textosIa: [...(estadoAgente?.campos?.textosIa || []), marca].slice(-8) });
  const ids = [];
  // "digitando..." / "gravando áudio..." antes de enviar (dados.simular, em segundos; máx. 15).
  // A Evolution mostra a presença durante o `delay` e só então entrega a mensagem.
  const ehAudio = dados.midia?.url && dados.midia.tipo === 'audio';
  const simular = Math.min(15, Math.max(0, Number(dados.simular ?? (ehAudio ? 3 : 0)) || 0));
  const delay = simular ? { delay: Math.round(simular * 1000) } : {};
  if (dados.midia?.url) {
    if (ehAudio) {
      // encoding:true = converte para nota de voz (chega como gravação, não como arquivo).
      ids.push(await evolution('sendWhatsAppAudio', { number: numero, audio: dados.midia.url, encoding: true, ...delay }));
      if (texto) ids.push(await evolution('sendText', { number: numero, text: texto }));
    } else {
      const { mimetype, fileName } = tipoDoArquivo(dados.midia);
      ids.push(await evolution('sendMedia', { number: numero, mediatype: MIME[dados.midia.tipo] || 'document', mimetype, caption: texto, media: dados.midia.url, fileName, ...delay }));
    }
  } else if (texto) {
    ids.push(await evolution('sendText', { number: numero, text: texto, ...delay }));
  }
  // Ids das mensagens enviadas (áudio/foto sem texto também ganham o ícone de Bot).
  const novos = ids.filter(Boolean).map((id) => ({ ...marca, id }));
  if (novos.length) {
    estadoAgente = await gravarEstado(phone, estadoAgente, { textosIa: [...(estadoAgente?.campos?.textosIa || []), ...novos].slice(-10) }).catch(() => estadoAgente);
    for (const id of ids.filter(Boolean)) await marcarOrigemPorId(phone, id, por);
  }
  return estadoAgente;
}



// ---------- passos ----------
function dentroDaFaixa(f, l) {
  const [h1, m1] = String(f.de).split(':').map(Number);
  const [h2, m2] = String(f.ate).split(':').map(Number);
  const ini = h1 * 60 + m1;
  const fim = (h2 * 60 + m2) || 1440;
  const diaOk = !Array.isArray(f.dias) || f.dias.length === 0 || f.dias.includes(l.dia);
  return diaOk && l.minutos >= ini && l.minutos < fim;
}

function validar(formato, texto) {
  const t = String(texto || '').trim();
  const dig = t.replace(/\D/g, '');
  switch (formato) {
    case 'telefone': return dig.length >= 10 && dig.length <= 13;
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t);
    case 'numero': return /^-?\d+([.,]\d+)?$/.test(t.replace(/\s/g, ''));
    case 'cpf_cnpj': return dig.length === 11 || dig.length === 14;
    case 'data': return /^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(t);
    default: return true;
  }
}

async function escolherComIA(opcoes, mensagem) {
  if (!mensagem) return -1;
  const lista = opcoes.map((o, i) => `${i + 1}. ${o.descricao}`).join('\n');
  let escolha = -1;
  await gerarTextoGroq({
    prompt: `Mensagem do cliente: "${String(mensagem).slice(0, 800)}"\n\nQual opção abaixo descreve essa mensagem? Responda SOMENTE em JSON {"opcao": N}, com N = número da primeira opção que combinar, ou 0 se nenhuma.\n\n${lista}`,
    temperature: 0, maxTokens: 30, json: true, timeoutMs: 8000, tag: 'bots-condicao-ia',
    validar: (t) => { try { const n = Number(JSON.parse(t).opcao); if (Number.isInteger(n) && n >= 0 && n <= opcoes.length) { escolha = n - 1; return true; } } catch { /* tenta outro modelo */ } return false; },
  });
  return escolha;
}

async function aplicarAcao(phone, dados) {
  if (dados.tipo === 'fechar_conversa') { await fecharConversa(phone, { pararBots: false }); return; }
  const leads = await rest(`leads?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(phone)}&select=id,tags&limit=1`).catch(() => null);
  const lead = leads?.[0];
  if (!lead) return;
  if (dados.tipo === 'etapa' && dados.valor) {
    // Mesmo comportamento do funil: ir para Concluído arquiva; sair dele volta a aparecer nas conversas.
    const etapa = (await rest(`funnel_stages?id=eq.${dados.valor}&select=name&limit=1`).catch(() => null))?.[0];
    const concluido = String(etapa?.name || '').toLowerCase().includes('conclu');
    await rest(`leads?id=eq.${lead.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
      funnel_stage_id: dados.valor, updated_at: new Date().toISOString(),
      ...(concluido ? { status: 'CONCLUIDO', archived: true } : { status: 'ENTRADA', archived: false }),
    }) });
    return;
  }
  const etiquetas = String(dados.valor || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!etiquetas.length) return;
  const atuais = Array.isArray(lead.tags) ? lead.tags : [];
  const novas = dados.tipo === 'tag_remove' ? atuais.filter((t) => !etiquetas.includes(t)) : [...new Set([...atuais, ...etiquetas])];
  await rest(`leads?id=eq.${lead.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ tags: novas, updated_at: new Date().toISOString() }) });
}

// Roda o bot a partir de `passoId` até precisar esperar ou acabar.
async function executar(phone, bot, passoId, sessao, vars, { emLinha = true } = {}) {
  let atual = passoId;
  let estadoAgente = await lerEstado(phone).catch(() => null);
  for (let n = 0; n < MAX_PASSOS_POR_RODADA; n++) {
    const passo = (bot.passos || []).find((p) => p.id === atual);
    if (!passo) { // fim do caminho (ou "Finalizar"): volta pro bot de origem, se houver
      await terminar(phone, bot, sessao, vars);
      return;
    }
    const d = passo.dados || {};
    const s = passo.saidas || {};
    let proximo = s.proximo ?? null;

    switch (passo.tipo) {
      case 'mensagem':
        estadoAgente = await enviarMensagem(phone, d, vars, estadoAgente, `Bot: ${bot.nome || 'sem nome'}`);
        break;
      case 'reacao':
        if (vars.ultimaMensagemId) await evolution('sendReaction', { key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id: vars.ultimaMensagemId }, reaction: d.emoji || '👍' }).catch((e) => console.warn(e.message));
        break;
      case 'pausa': {
        const modo = d.modo || 'tempo';
        if (modo === 'condicoes') {
          // Igual ao Kommo ("logic: or"): segue pela condição que acontecer PRIMEIRO.
          //  - horário: se já estiver dentro da faixa agora, segue na hora; senão, quando a faixa abrir (cron).
          //  - tempo: quando o tempo passar (cron; curto roda aqui mesmo).
          //  - resposta: quando o cliente mandar mensagem (processarMensagemBots).
          const conds = d.condicoes || [];
          const l = agoraLocal();
          const iHorario = conds.findIndex((c) => c.tipo === 'horario' && dentroDaFaixa(c, l));
          if (iHorario >= 0) { proximo = s[`c${iHorario}`] ?? null; break; }
          const tempos = conds.map((c, i) => ({ c, i })).filter((x) => x.c.tipo === 'tempo');
          const menor = tempos.sort((a, b) => (Number(a.c.segundos) || 0) - (Number(b.c.segundos) || 0))[0];
          const temOutra = conds.some((c) => c.tipo !== 'tempo');
          if (menor && !temOutra && emLinha && (Number(menor.c.segundos) || 0) <= PAUSA_EM_LINHA_MAX_S) {
            await new Promise((ok) => setTimeout(ok, (Number(menor.c.segundos) || 0) * 1000));
            proximo = s[`c${menor.i}`] ?? null; break;
          }
          await gravarSessao(phone, sessao, { botId: bot.id, passo: passo.id, vars, esperando: {
            tipo: 'condicoes',
            ate: menor ? new Date(Date.now() + (Number(menor.c.segundos) || 0) * 1000).toISOString() : null,
            saidaTempo: menor ? (s[`c${menor.i}`] ?? null) : null,
            temTempo: !!menor,
            resposta: conds.some((c) => c.tipo === 'resposta'),
            saidaResposta: (() => { const i = conds.findIndex((c) => c.tipo === 'resposta'); return i >= 0 ? (s[`c${i}`] ?? null) : null; })(),
          } });
          return;
        }
        if (modo === 'tempo') {
          const seg = Math.max(0, Number(d.segundos) || 0);
          if (emLinha && seg <= PAUSA_EM_LINHA_MAX_S) { await new Promise((ok) => setTimeout(ok, seg * 1000)); break; }
          await gravarSessao(phone, sessao, { botId: bot.id, passo: passo.id, vars, esperando: { tipo: 'tempo', ate: new Date(Date.now() + seg * 1000).toISOString(), saida: s.proximo ?? null } });
          return;
        }
        if (modo === 'resposta') {
          const t = Number(d.timeoutSegundos) || 0;
          await gravarSessao(phone, sessao, { botId: bot.id, passo: passo.id, vars, esperando: { tipo: 'resposta', ate: t ? new Date(Date.now() + t * 1000).toISOString() : null, saida: s.resposta ?? null, saidaTimeout: s.timeout ?? null } });
          return;
        }
        // horário: segue pela faixa atual. Fora de todas: se a saída "Fora dos horários" estiver ligada,
        // segue por ela na hora; se não estiver, espera abrir (o cron confere a cada minuto).
        const l = agoraLocal();
        const i = (d.faixas || []).findIndex((f) => dentroDaFaixa(f, l));
        if (i >= 0) { proximo = s[`f${i}`] ?? null; break; }
        if (s.senao) { proximo = s.senao; break; }
        await gravarSessao(phone, sessao, { botId: bot.id, passo: passo.id, vars, esperando: { tipo: 'horario' } });
        return;
      }
      case 'condicao_ia': {
        if (precisaEsperarResposta(vars)) { await esperarRespostaNaCondicao(phone, bot, passo, sessao, vars); return; }
        vars = { ...vars, consumida: true };
        const i = await escolherComIA(d.opcoes || [], vars.ultimaMensagem);
        proximo = i >= 0 ? (s[`o${i}`] ?? null) : (s.senao ?? null);
        break;
      }
      case 'condicao': {
        if (precisaEsperarResposta(vars)) { await esperarRespostaNaCondicao(phone, bot, passo, sessao, vars); return; }
        vars = { ...vars, consumida: true };
        const msg = normalizar(vars.ultimaMensagem);
        const i = (d.regras || []).findIndex((r) => {
          const v = normalizar(r.valor);
          if (!v) return false;
          if (r.operador === 'igual') return msg === v;
          if (r.operador === 'começa com') return msg.startsWith(v);
          if (r.operador === 'termina com') return msg.endsWith(v);
          return msg.includes(v);
        });
        proximo = i >= 0 ? (s[`r${i}`] ?? null) : (s.senao ?? null);
        break;
      }
      case 'validacao':
        if (precisaEsperarResposta(vars)) { await esperarRespostaNaCondicao(phone, bot, passo, sessao, vars); return; }
        vars = { ...vars, consumida: true };
        proximo = validar(d.formato, vars.ultimaMensagem) ? (s.ok ?? null) : (s.erro ?? null);
        break;
      case 'acao':
        await aplicarAcao(phone, d).catch((e) => console.warn('[bots] ação:', e.message));
        break;
      case 'iniciar_bot': {
        // Com a saída "Próximo" ligada: quando o outro bot terminar, ESTE bot continua por ela.
        // Sem ela: passa a conversa de vez (como antes).
        const outro = d.botId ? await lerBot(d.botId) : null;
        if (!outro?.inicio) { console.warn(`[bots] "${bot.nome}": bot para iniciar não existe ou não tem passo inicial.`); break; }
        await chamarOutroBot(phone, bot, outro, sessao, vars, s.proximo ?? null);
        return;
      }
      case 'fim': {
        // "Finalizar": só parar, ou parar e iniciar outro bot.
        if (d.depois === 'bot' && d.botId) {
          const outro = await lerBot(d.botId);
          if (outro?.inicio) { await chamarOutroBot(phone, bot, outro, sessao, vars, null); return; }
        }
        proximo = null;
        break;
      }
      default:
        proximo = null;
    }
    atual = proximo;
    if (sessao?.id) sessao = await gravarSessao(phone, sessao, { botId: bot.id, passo: atual, vars, esperando: null });
  }
  console.warn(`[bots] "${bot.nome}" passou de ${MAX_PASSOS_POR_RODADA} passos seguidos — parado (provável laço no desenho).`);
  await encerrarSessao(sessao);
}

// Passa a conversa para `outro`. Se `voltarPara` (passo deste bot) vier, guarda na pilha pra continuar
// por ele quando o outro bot terminar.
async function chamarOutroBot(phone, bot, outro, sessao, vars, voltarPara) {
  const pilha = Array.isArray(sessao?.campos?.pilha) ? [...sessao.campos.pilha] : [];
  if (voltarPara) {
    if (pilha.length >= 5) console.warn('[bots] muitos bots encadeados — não vai voltar ao bot de origem.');
    else pilha.push({ botId: bot.id, passo: voltarPara, viaBot: sessao?.campos?.viaBot === true });
  } else {
    await contar(bot, 'concluidos');
  }
  // Se o outro bot já estava rodando à parte nesta conversa, aquela cópia sai (fica só esta).
  for (const x of await lerSessoes(phone)) if (x.id !== sessao?.id && x.campos?.botId === outro.id) await encerrarSessao(x);
  const nova = await gravarSessao(phone, sessao, { botId: outro.id, passo: outro.inicio, vars, esperando: null, pilha, viaBot: true, iniciadaEm: new Date().toISOString() });
  await contar(outro, 'lancados');
  await executar(phone, outro, outro.inicio, nova, vars);
}

// O bot terminou. Se foi chamado por outro bot com "Próximo", continua o de origem; senão encerra.
async function terminar(phone, bot, sessao, vars) {
  await contar(bot, 'concluidos');
  const pilha = Array.isArray(sessao?.campos?.pilha) ? [...sessao.campos.pilha] : [];
  while (pilha.length) {
    const topo = pilha.pop();
    const pai = await lerBot(topo.botId);
    if (pai && (pai.ativo === true || topo.viaBot) && (pai.passos || []).some((p) => p.id === topo.passo)) {
      const s = await gravarSessao(phone, sessao, { botId: pai.id, passo: topo.passo, vars, esperando: null, pilha, viaBot: topo.viaBot === true });
      await executar(phone, pai, topo.passo, s, vars);
      return;
    }
  }
  await encerrarSessao(sessao);
}

// Cada mensagem do cliente só é avaliada por UMA condição. Se a mensagem já foi usada (ou o bot foi
// iniciado à mão, sem mensagem), a condição ESPERA a próxima resposta do cliente — igual ao Kommo.
// Evita o laço "Não consegui entender" → condição → "Não consegui entender"… sem o cliente responder.
function precisaEsperarResposta(vars) {
  return !String(vars?.ultimaMensagem || '').trim() || vars?.consumida === true;
}
async function esperarRespostaNaCondicao(phone, bot, passo, sessao, vars) {
  await gravarSessao(phone, sessao, { botId: bot.id, passo: passo.id, vars, esperando: { tipo: 'condicao', passo: passo.id } });
}

async function iniciar(phone, bot, vars, { viaBot = false } = {}) {
  if (!bot.inicio) return false;
  // Vários bots podem rodar juntos; só o MESMO bot é reiniciado (não roda 2 cópias dele na conversa).
  for (const s of await lerSessoes(phone)) if (s.campos?.botId === bot.id) await encerrarSessao(s);
  const sessao = await gravarSessao(phone, null, { botId: bot.id, passo: bot.inicio, vars, esperando: null, iniciadaEm: new Date().toISOString(), pilha: [], viaBot });
  await contar(bot, 'lancados');
  await executar(phone, bot, bot.inicio, sessao, vars);
  return true;
}

// ---------- entradas ----------
export async function processarMensagemBots({ phone, text, msg, senderName }) {
  try {
    if (!phone) return false;
    const vars = { ultimaMensagem: text || '', ultimaMensagemId: msg?.key?.id || null, nome: senderName || '', consumida: false };

    // Marca a hora da mensagem (pra saber o que é "nova conversa").
    const estado = await lerEstado(phone).catch(() => null);
    const anterior = estado?.campos?.ultimaEntradaEm ? new Date(estado.campos.ultimaEntradaEm).getTime() : 0;
    // "Fechar conversa": a primeira mensagem depois de fechada também é conversa nova. A marca sai aqui.
    const fechadaEm = estado?.campos?.conversaFechadaEm ? new Date(estado.campos.conversaFechadaEm).getTime() : 0;
    const estavaFechada = fechadaEm > 0 && fechadaEm >= anterior;
    await gravarEstado(phone, estado, { ultimaEntradaEm: new Date().toISOString(), ...(fechadaEm ? { conversaFechadaEm: null } : {}) }).catch(() => null);
    const novaConversa = estavaFechada || !anterior || Date.now() - anterior > NOVA_CONVERSA_HORAS * 3600000;

    // Cada bot rodando na conversa recebe a mensagem (cada um segue o próprio desenho).
    const sessoes = await lerSessoes(phone);
    const rodando = new Set();
    let cuidou = false;
    for (const sessao of sessoes) {
      const bot = await lerBot(sessao.campos?.botId);
      if (!podeRodar(bot, sessao)) { await encerrarSessao(sessao); continue; }
      rodando.add(bot.id);
      cuidou = true; // há bot cuidando desta conversa
      try {
        const esp = sessao.campos?.esperando;
        if (esp?.tipo === 'condicao') {
          // A condição estava esperando a resposta: avalia agora com a mensagem nova.
          const v = { ...(sessao.campos.vars || {}), ...vars, consumida: false };
          const s = await gravarSessao(phone, sessao, { ...sessao.campos, vars: v, esperando: null });
          await executar(phone, bot, esp.passo, s, v);
        } else if (esp?.tipo === 'resposta') {
          const v = { ...(sessao.campos.vars || {}), ...vars };
          const s = await gravarSessao(phone, sessao, { ...sessao.campos, vars: v, esperando: null });
          await executar(phone, bot, esp.saida, s, v);
        } else if (esp?.tipo === 'condicoes' && esp.resposta) {
          const v = { ...(sessao.campos.vars || {}), ...vars };
          const s = await gravarSessao(phone, sessao, { ...sessao.campos, vars: v, esperando: null });
          await executar(phone, bot, esp.saidaResposta, s, v);
        } else if (esp?.tipo === 'condicoes') {
          // Pausa sem condição de resposta: guarda a última mensagem (pra condições seguintes) e continua esperando.
          await gravarSessao(phone, sessao, { ...sessao.campos, vars: { ...(sessao.campos.vars || {}), ...vars } });
        }
      } catch (err) {
        console.error(`[bots] "${bot.nome}":`, err?.message || err); // um bot com erro não trava os outros
      }
    }

    const bots = await botsAtivos();
    const texto = normalizar(text);
    // Gatilhos: só bots ATIVOS, e que ainda não estão rodando nesta conversa.
    const disparar = bots.filter((b) => !rodando.has(b.id) && (b.gatilhos || []).some((g) =>
      (g.tipo === 'nova_conversa' && novaConversa)
      || (g.tipo === 'palavra_chave' && String(g.valor || '').split(',').map(normalizar).filter(Boolean).some((p) => texto.includes(p)))));
    for (const bot of disparar) {
      if (await iniciar(phone, bot, vars).catch((err) => { console.error(`[bots] "${bot.nome}":`, err?.message || err); return false; })) cuidou = true;
    }
    return cuidou;
  } catch (err) {
    console.error('[bots] erro (não afeta o recebimento da mensagem):', err?.message || err);
    return false;
  }
}

export async function retomarBotsVencidos() {
  try {
    const agora = new Date().toISOString();
    const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.bot_sessao&campos->>esperando=not.is.null&select=id,titulo,campos&order=updated_at.asc&limit=30`);
    let feitos = 0;
    for (const sessao of linhas || []) {
      if (feitos >= 5) break; // o cron tem ~8 s
      const esp = sessao.campos?.esperando;
      if (!esp) continue;
      const bot = await lerBot(sessao.campos.botId);
      if (!podeRodar(bot, sessao)) { await encerrarSessao(sessao); continue; }
      const phone = sessao.titulo;
      const vars = sessao.campos.vars || {};
      if (esp.tipo === 'tempo' && esp.ate && esp.ate <= agora) {
        const s = await gravarSessao(phone, sessao, { ...sessao.campos, esperando: null });
        await executar(phone, bot, esp.saida, s, vars, { emLinha: false }); feitos++;
      } else if (esp.tipo === 'resposta' && esp.ate && esp.ate <= agora) {
        const s = await gravarSessao(phone, sessao, { ...sessao.campos, esperando: null });
        await executar(phone, bot, esp.saidaTimeout, s, vars, { emLinha: false }); feitos++;
      } else if (esp.tipo === 'condicoes') {
        const passo = (bot.passos || []).find((p) => p.id === sessao.campos.passo);
        if (!passo) { await encerrarSessao(sessao); continue; }
        const l = agoraLocal();
        const iHorario = (passo.dados?.condicoes || []).findIndex((c) => c.tipo === 'horario' && dentroDaFaixa(c, l));
        if (iHorario >= 0) {
          const s = await gravarSessao(phone, sessao, { ...sessao.campos, esperando: null });
          await executar(phone, bot, passo.saidas?.[`c${iHorario}`] ?? null, s, vars, { emLinha: false }); feitos++;
        } else if (esp.temTempo && esp.ate && esp.ate <= agora) {
          const s = await gravarSessao(phone, sessao, { ...sessao.campos, esperando: null });
          await executar(phone, bot, esp.saidaTempo, s, vars, { emLinha: false }); feitos++;
        }
      } else if (esp.tipo === 'horario') {
        const passo = (bot.passos || []).find((p) => p.id === sessao.campos.passo);
        const l = agoraLocal();
        const i = (passo?.dados?.faixas || []).findIndex((f) => dentroDaFaixa(f, l));
        if (!passo) { await encerrarSessao(sessao); continue; }
        if (i >= 0) {
          const s = await gravarSessao(phone, sessao, { ...sessao.campos, esperando: null });
          await executar(phone, bot, passo.saidas?.[`f${i}`] ?? null, s, vars, { emLinha: false }); feitos++;
        }
      }
    }
  } catch (err) {
    console.error('[bots] erro ao retomar:', err?.message || err);
  }
}

export async function iniciarBotManual({ phone, botId, nome, atendenteId }) {
  const bot = await lerBot(botId);
  if (!bot) throw Object.assign(new Error('Bot não encontrado.'), { status: 404 });
  if (bot.ativo !== true) throw Object.assign(new Error('Esse bot está desligado.'), { status: 409 });
  if (!bot.inicio) throw Object.assign(new Error('Esse bot não tem passo inicial.'), { status: 409 });
  await iniciar(String(phone).replace(/\D/g, ''), bot, { nome: nome || '', ultimaMensagem: '', atendenteId: atendenteId || null });
}

// ---------- usados pelas regras das etapas (api/_lib/regras-etapa.js) ----------
// A regra foi criada pelo usuário na etapa: isso conta como "ligar" o bot (roda mesmo desligado).
export async function iniciarBotPorRegra(phone, botId, nome) {
  const bot = await lerBot(botId);
  if (!bot?.inicio) throw new Error('bot não existe ou não tem passo inicial');
  await iniciar(String(phone).replace(/\D/g, ''), bot, { nome: nome || '', ultimaMensagem: '' }, { viaBot: true });
}
export async function enviarMensagemPorRegra(phone, dados, vars = {}) {
  const estado = await lerEstado(phone).catch(() => null);
  await enviarMensagem(phone, dados, vars, estado, 'Bot: regra da etapa');
}
