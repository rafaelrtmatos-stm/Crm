// Postar STATUS para TODOS os contatos, em lotes (como o celular faz, só que aos poucos).
// Com a agenda inteira de uma vez a Evolution estourava o tempo (408) e chegava a derrubar a conexão.
// Aqui: lista todos os contatos (@s.whatsapp.net) da Evolution, guarda uma fila em robozinho_knowledge
// (tipo 'status_fila') e entrega LOTE contatos por vez: o 1º lote na hora, os demais um por minuto
// pelo relógio (rota enviar-agendadas). Cada lote é um envio; no seu próprio celular o "Meu status"
// pode aparecer repetido (um por lote) — os contatos veem só o deles.
import { EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME, SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

export const LOTE_STATUS = 250;
const evo = { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' };

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

/** Todos os contatos (pessoas) que a Evolution conhece, sem grupos/listas, sem repetir. */
export async function todosOsContatos() {
  const r = await fetch(`${EVOLUTION_API_URL}/chat/findContacts/${INSTANCE_NAME}`, {
    method: 'POST', headers: evo, body: JSON.stringify({ where: {} }), signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error(`findContacts ${r.status}`);
  const d = await r.json();
  const lista = Array.isArray(d) ? d : (d?.contacts || d?.records || []);
  const jids = new Set();
  for (const c of lista) {
    const jid = String(c?.remoteJid || c?.id || '');
    if (!jid.endsWith('@s.whatsapp.net')) continue;
    const dig = jid.replace(/@.*$/, '').replace(/\D/g, '');
    if (dig.length < 10 || dig.length > 15) continue;
    jids.add(`${dig}@s.whatsapp.net`);
  }
  return [...jids];
}

// Postagem = o status como VOCÊ vê: um só, mesmo saindo em vários lotes. Guarda os ids de cada lote
// (robozinho_knowledge tipo 'status_post') para mostrar como um, somar quem viu e apagar todos de uma vez.
async function anotarIdNaPostagem(postId, id) {
  if (!postId || !id) return;
  const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_post&titulo=eq.${encodeURIComponent(postId)}&select=id,campos&limit=1`).catch(() => []);
  if (!ja?.[0]) return;
  const ids = [...new Set([...(ja[0].campos?.ids || []), id])];
  await rest(`robozinho_knowledge?id=eq.${ja[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos: { ...ja[0].campos, ids } }) }).catch(() => null);
}

// Mescla campos no registro da postagem (erro real, contagem de não confirmados, falha da fila) —
// é o que permite a tela/Agenda mostrarem o que de fato aconteceu em vez de um genérico.
async function anotarNaPostagem(postId, patch) {
  if (!postId) return;
  const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_post&titulo=eq.${encodeURIComponent(postId)}&select=id,campos&limit=1`).catch(() => []);
  if (!ja?.[0]) return;
  await rest(`robozinho_knowledge?id=eq.${ja[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos: { ...ja[0].campos, ...patch } }) }).catch(() => null);
}

// Extrai a mensagem legível do erro da Evolution (ela responde JSON com message/response.message).
function textoDoErro(status, txt) {
  let msg = '';
  try { const j = JSON.parse(txt); msg = j?.response?.message || j?.message || j?.error || ''; if (Array.isArray(msg)) msg = msg.join('; '); } catch { /* não é JSON */ }
  const limpo = String(msg || txt || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  return `Evolution recusou (${status})${limpo ? `: ${limpo}` : ''}`;
}

// Devolve { resultado: 'ok'|'falhou'|'inconfirmado', erro? } — o erro REAL nunca é jogado fora:
// quem chamou decide o que mostrar, mas o motivo fica guardado na fila e na postagem.
async function enviarLote(corpo, jids, postId) {
  const payload = { ...corpo, allContacts: false, statusJidList: jids };
  let r;
  try {
    r = await fetch(`${EVOLUTION_API_URL}/message/sendStatus/${INSTANCE_NAME}`, {
      method: 'POST', headers: evo, body: JSON.stringify({ statusMessage: payload, ...payload }), signal: AbortSignal.timeout(50000),
    });
  } catch (e) {
    const erro = `Sem resposta da Evolution: ${String(e?.message || e).slice(0, 160)}`;
    console.warn('[status-fila] lote sem resposta:', erro);
    return { resultado: 'falhou', erro };
  }
  if (r.ok) {
    const d = await r.json().catch(() => null);
    await anotarIdNaPostagem(postId, d?.key?.id);
    return { resultado: 'ok' };
  }
  const txt = await r.text().catch(() => '');
  if (r.status === 408) {
    // 408 = a Evolution desistiu de esperar; o envio COSTUMA terminar, mas não há confirmação.
    // Avança (repetir o lote duplicaria o status para esses contatos), porém fica registrado
    // como NÃO CONFIRMADO na postagem — nada de tratar como certeza.
    console.warn('[status-fila] lote com 408 (não confirmado):', String(txt).slice(0, 120));
    return { resultado: 'inconfirmado', erro: textoDoErro(408, txt) };
  }
  const erro = textoDoErro(r.status, txt);
  console.warn('[status-fila] lote falhou:', erro);
  return { resultado: 'falhou', erro };
}

/** Cria a fila e já entrega o 1º lote. Devolve { total, lotes, primeiro, erroPrimeiro, postId } —
 *  primeiro é 'ok'|'falhou'|'inconfirmado' e erroPrimeiro traz o motivo real quando não é 'ok'. */
export async function postarStatusEmLotes(corpo) {
  const jids = await todosOsContatos();
  if (!jids.length) throw new Error('Nenhum contato encontrado na Evolution.');
  const lotes = Math.ceil(jids.length / LOTE_STATUS);
  const postId = `post-${Date.now()}`;
  await rest('robozinho_knowledge', {
    method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'status_post', titulo: postId, conteudo: '', status: 'approved',
      campos: { ids: [], tipo: corpo.type, texto: corpo.type === 'text' ? corpo.content : (corpo.caption || ''), mediaUrl: corpo.type === 'text' ? null : corpo.content, corFundo: corpo.backgroundColor || null, criadoEm: new Date().toISOString(), total: jids.length } }),
  }).catch(() => null);
  const primeiro = await enviarLote(corpo, jids.slice(0, LOTE_STATUS), postId);
  const entregue = primeiro.resultado === 'ok' || primeiro.resultado === 'inconfirmado';
  const posicao = entregue ? Math.min(LOTE_STATUS, jids.length) : 0;
  const inconfirmados = primeiro.resultado === 'inconfirmado' ? posicao : 0;
  if (inconfirmados) await anotarNaPostagem(postId, { inconfirmados });
  if (primeiro.resultado === 'falhou') await anotarNaPostagem(postId, { erroPrimeiroLote: primeiro.erro });
  if (posicao < jids.length) {
    await rest('robozinho_knowledge', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        company_id: COMPANY_ID, tipo: 'status_fila', titulo: `status-${Date.now()}`, conteudo: '', status: 'approved',
        campos: { corpo, jids, posicao, falhas: primeiro.resultado === 'falhou' ? 1 : 0, ultimoErro: primeiro.erro || null, inconfirmados, postId, criadoEm: new Date().toISOString() },
      }),
    });
  }
  console.log(`[status-fila] status para ${jids.length} contatos em ${lotes} lotes (1º: ${primeiro.resultado}${primeiro.erro ? ` — ${primeiro.erro}` : ''})`);
  return { total: jids.length, lotes, primeiro: primeiro.resultado, erroPrimeiro: primeiro.erro || null, postId };
}

/** Relógio (a cada minuto): entrega o próximo lote de cada fila aberta. */
export async function processarFilaStatus() {
  try {
    const filas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_fila&select=id,campos&order=id.asc&limit=3`);
    for (const f of filas || []) {
      const c = f.campos || {};
      const jids = Array.isArray(c.jids) ? c.jids : [];
      const pos = Number(c.posicao) || 0;
      const terminou = pos >= jids.length;
      const desistiu = !terminou && (c.falhas || 0) >= 5;
      const expirou = !terminou && Date.now() - new Date(c.criadoEm).getTime() > 24 * 3600 * 1000;
      // Fila terminada, com falhas demais ou com mais de 1 dia (o status já expirou): encerra.
      // Se encerrou SEM entregar tudo, a postagem fica marcada com o motivo real e, quando a fila
      // desistiu por falhas, o admin recebe push — nada de a fila sumir em silêncio.
      if (terminou || desistiu || expirou) {
        if (desistiu || expirou) {
          const motivo = desistiu ? 'A fila desistiu depois de 5 falhas.' : 'Passou de 24 horas e o status expirou.';
          await anotarNaPostagem(c.postId, { falhaFila: { motivo, erro: c.ultimoErro || null, entregues: pos, total: jids.length, em: new Date().toISOString() } });
          if (desistiu) {
            try {
              const { enviarPush } = await import('./push.js');
              await enviarPush({ titulo: 'Status não chegou para todos os contatos', corpo: `Entregue para ${pos} de ${jids.length} contatos. ${c.ultimoErro || motivo}`, tag: `status-fila-${f.id}` });
            } catch { /* sem push: fica marcado na postagem */ }
          }
        }
        await rest(`robozinho_knowledge?id=eq.${f.id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
        console.log(`[status-fila] fila encerrada: ${pos}/${jids.length} contatos${desistiu ? ` (desistiu: ${c.ultimoErro || ''})` : ''}`);
        continue;
      }
      const lote = jids.slice(pos, pos + LOTE_STATUS);
      const r = await enviarLote(c.corpo, lote, c.postId);
      let campos;
      if (r.resultado === 'falhou') {
        campos = { ...c, falhas: (c.falhas || 0) + 1, ultimoErro: r.erro };
      } else {
        campos = { ...c, posicao: pos + lote.length, ultimoErro: r.resultado === 'inconfirmado' ? r.erro : c.ultimoErro || null };
        if (r.resultado === 'inconfirmado') {
          campos.inconfirmados = (c.inconfirmados || 0) + lote.length;
          await anotarNaPostagem(c.postId, { inconfirmados: campos.inconfirmados });
        }
      }
      await rest(`robozinho_knowledge?id=eq.${f.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos }) });
      console.log(`[status-fila] lote ${r.resultado}: ${campos.posicao}/${jids.length}${r.erro ? ` — ${r.erro}` : ''}`);
      break; // um lote por minuto no total, para não pesar a Evolution
    }
  } catch (err) {
    console.warn('[status-fila] erro:', err?.message || err);
  }
}

/** Para o envio que ainda está em andamento desta postagem (usado ao apagar). */
export async function cancelarFilaDaPostagem(postId) {
  if (!postId) return;
  await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_fila&campos->>postId=eq.${encodeURIComponent(postId)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
}
