// Status dos contatos chegando pelo webhook (remoteJid status@broadcast). A Evolution nem sempre guarda
// os status no banco dela (aí a busca ao vivo volta vazia), então guardamos aqui: o item em
// robozinho_knowledge (tipo 'status_wa', titulo = id do status) e a mídia no bucket whatsapp-media
// (baixada na hora, enquanto o link do WhatsApp ainda vale). Status apagado (REVOKE) fica marcado.
import { SUPABASE_URL, SUPABASE_ANON_KEY, COMPANY_ID, EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME, supabaseHeaders } from './whatsapp-config.js';
import { timestampParaIso } from './timestamp.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

function autorDoStatus(msg) {
  let part = String(msg?.key?.participant || msg?.participant || '');
  if (part.endsWith('@lid')) part = String(msg?.key?.participantAlt || msg?.key?.participantPn || part);
  return part.replace(/@.*$/, '').replace(/\D/g, '');
}

/** Prévia do link de um status de texto (o WhatsApp já manda pronta: título, descrição e miniatura). */
export function linkDoStatus(node) {
  const e = node?.extendedTextMessage;
  if (!e) return null;
  const url = e.canonicalUrl || e.matchedText || (String(e.text || '').match(/https?:\/\/\S+/) || [])[0];
  if (!url) return null;
  let miniatura = null;
  const t = e.jpegThumbnail;
  if (typeof t === 'string' && t.length > 0 && t.length < 200000) miniatura = `data:image/jpeg;base64,${t}`;
  else if (t && typeof t === 'object') {
    const bytes = Array.isArray(t.data) ? t.data : Object.values(t);
    if (bytes.length && bytes.length < 150000) miniatura = `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
  }
  return { url: /^https?:/i.test(url) ? url : `https://${url}`, titulo: e.title || null, descricao: e.description || null, miniatura };
}

// Por padrão NÃO guarda foto/vídeo/áudio de status no Supabase (economiza Storage e egress): a faixa busca o
// arquivo ao vivo na Evolution (/api/whatsapp-media), pelas 24h de vida do status. WA_STATUS_GUARDAR_MIDIA=1
// volta ao comportamento antigo (baixa e guarda uma cópia no bucket whatsapp-media), útil se a sua Evolution
// não mantiver os status e eles abrirem vazios.
const GUARDAR_MIDIA_STATUS = ['1', 'true', 'sim'].includes(String(process.env.WA_STATUS_GUARDAR_MIDIA || '').trim().toLowerCase());

async function baixarMidia(msg, id, tipo) {
  try {
    const r = await fetch(`${EVOLUTION_API_URL}/chat/getBase64FromMediaMessage/${INSTANCE_NAME}`, {
      method: 'POST',
      headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, convertToMp4: tipo === 'video' }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) { console.warn('[status-captura] mídia não baixou:', r.status); return null; }
    const d = await r.json();
    let b64 = d?.base64 || d?.data;
    if (typeof b64 !== 'string' || !b64) return null;
    let mime = d?.mimetype || (tipo === 'video' ? 'video/mp4' : tipo === 'audio' ? 'audio/ogg' : 'image/jpeg');
    const pre = /^data:([^;,]+)[^,]*;base64,/i.exec(b64);
    if (pre) { b64 = b64.slice(pre[0].length); mime = pre[1] || mime; }
    const ext = (mime.split('/')[1] || 'bin').split(';')[0].replace(/[^a-z0-9]/gi, '');
    const caminho = `status/${new Date().toISOString().slice(0, 10)}/${id}.${ext}`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/whatsapp-media/${caminho}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': mime, 'x-upsert': 'true' },
      body: Buffer.from(b64, 'base64'),
    });
    if (!up.ok) { console.warn('[status-captura] upload falhou:', up.status); return null; }
    return `${SUPABASE_URL}/storage/v1/object/public/whatsapp-media/${caminho}`;
  } catch (err) {
    console.warn('[status-captura] mídia:', err?.message || err);
    return null;
  }
}

/** Chamado pelo webhook para cada mensagem com remoteJid 'status@broadcast'. Nunca lança erro. */
export async function capturarStatus(msg) {
  try {
    const m = msg?.message || {};
    // Apagado pelo autor
    const pm = m.protocolMessage;
    if (pm) {
      if ((pm.type === 'REVOKE' || pm.type === 0) && pm?.key?.id) {
        const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&titulo=eq.${encodeURIComponent(pm.key.id)}&select=id,campos&limit=1`).catch(() => []);
        if (ja?.[0]) await rest(`robozinho_knowledge?id=eq.${ja[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos: { ...ja[0].campos, apagado: true } }) });
        console.log('[status-captura] status apagado pelo autor');
      }
      return;
    }
    if (m.reactionMessage || m.senderKeyDistributionMessage && Object.keys(m).length === 1) return;
    const id = msg?.key?.id;
    if (!id) return;
    const deMim = !!msg?.key?.fromMe;
    let telefone = deMim ? 'eu' : autorDoStatus(msg);
    // Código escondido (@lid): pergunta o telefone de verdade (e guarda), para mostrar nome e foto.
    if (telefone && telefone !== 'eu' && telefone.length > 13) {
      const { telefoneDoLid } = await import('./ligacao.js');
      const tel = await telefoneDoLid(`${telefone}@lid`).catch(() => null);
      if (tel) telefone = String(tel).replace(/\D/g, '');
    }
    if (!telefone) return;
    const node = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m;
    const tipo = node.imageMessage ? 'image' : node.videoMessage ? 'video' : node.audioMessage ? 'audio' : 'text';
    const texto = node.conversation || node.extendedTextMessage?.text || node.imageMessage?.caption || node.videoMessage?.caption || '';
    if (tipo === 'text' && !texto) return; // só chave de criptografia, sem conteúdo
    const cor = node.extendedTextMessage?.backgroundArgb;
    const corFundo = typeof cor === 'number' ? `#${(cor >>> 0).toString(16).padStart(8, '0').slice(2)}` : null;
    const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&titulo=eq.${encodeURIComponent(id)}&select=id&limit=1`).catch(() => []);
    if (ja?.[0]) return;
    const mediaUrl = tipo === 'text' ? null
      : GUARDAR_MIDIA_STATUS ? await baixarMidia(msg, id, tipo)
      : `/api/whatsapp-media?messageId=${encodeURIComponent(id)}`;
    const item = {
      id, deMim, telefone, nome: deMim ? 'Meu status' : (String(msg?.pushName || '').trim() || null),
      tipo, texto, corFundo, mediaUrl, link: linkDoStatus(node),
      criadoEm: timestampParaIso(msg?.messageTimestamp) || new Date().toISOString(),
    };
    await rest('robozinho_knowledge', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'status_wa', titulo: id, conteudo: '', campos: item, status: 'approved' }),
    });
    if (Math.random() < 0.05) await limparStatusAntigos(); // ~1 a cada 20 status: limpa mesmo que ninguém abra a faixa
    console.log(`[status-captura] status ${tipo} de ${deMim ? 'mim' : `***${telefone.slice(-4)}`} guardado${mediaUrl ? ' (com mídia)' : ''}`);
  } catch (err) {
    console.warn('[status-captura] erro:', err?.message || err);
  }
}

const PREFIXO_MIDIA_STATUS = `${SUPABASE_URL}/storage/v1/object/public/whatsapp-media/`;

/** Apaga os status com mais de 24h: o ARQUIVO no Storage (foto/vídeo/áudio) e a linha no banco. Também limpa os
 *  "visto por" com mais de 48h. Nunca lança erro; apaga no máximo 200 por chamada (o resto vai na próxima). */
export async function limparStatusAntigos() {
  try {
    const corte = encodeURIComponent(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    const velhos = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&campos->>criadoEm=lt.${corte}&select=id,campos&limit=200`).catch(() => []);
    if (velhos?.length) {
      const caminhos = velhos.map((l) => String(l.campos?.mediaUrl || '')).filter((u) => u.startsWith(PREFIXO_MIDIA_STATUS)).map((u) => decodeURIComponent(u.slice(PREFIXO_MIDIA_STATUS.length)));
      let arquivosOk = true;
      if (caminhos.length) {
        const r = await fetch(`${SUPABASE_URL}/storage/v1/object/whatsapp-media`, {
          method: 'DELETE',
          headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes: caminhos }),
          signal: AbortSignal.timeout(10000),
        }).catch(() => null);
        arquivosOk = !!r?.ok;
        if (!arquivosOk) console.warn('[status-captura] não apagou arquivos do Storage:', r?.status, '(confira a permissão de DELETE no bucket whatsapp-media)');
      }
      // Só apaga a linha se o arquivo saiu do Storage (senão perderia o caminho e o arquivo ficaria órfão).
      if (arquivosOk) {
        const ids = velhos.map((l) => l.id).join(',');
        await rest(`robozinho_knowledge?id=in.(${ids})`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
        console.log(`[status-captura] limpeza: ${velhos.length} status e ${caminhos.length} arquivos apagados`);
      }
    }
    const corteVisto = encodeURIComponent(new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString());
    await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_visto&campos->>em=lt.${corteVisto}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
  } catch (err) {
    console.warn('[status-captura] limpeza:', err?.message || err);
  }
}

/** Status guardados das últimas 24h (e apaga os mais antigos, inclusive os arquivos do Storage). */
export async function statusGuardados() {
  const desde = Date.now() - 24 * 60 * 60 * 1000;
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&select=campos&order=id.desc&limit=400`).catch(() => []);
  limparStatusAntigos().catch(() => null);
  return (linhas || []).map((l) => l.campos).filter((c) => c && c.id && new Date(c.criadoEm).getTime() >= desde);
}

/** Alguém viu o meu status (recibo 'read'/'played' de status@broadcast). */
export async function registrarVistoStatus(keyId, participante, quando) {
  try {
    let tel = String(participante || '');
    if (tel.endsWith('@lid')) {
      const { telefoneDoLid } = await import('./ligacao.js');
      tel = (await telefoneDoLid(tel, { perguntar: false }).catch(() => null)) || tel;
    }
    tel = String(tel).replace(/@.*$/, '').replace(/\D/g, '');
    if (!keyId || !tel) return;
    await rest('robozinho_knowledge', {
      method: 'POST', headers: { Prefer: 'return=minimal,resolution=ignore-duplicates' },
      body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'status_visto', titulo: `${keyId}:${tel}`, conteudo: '', status: 'approved', campos: { keyId, telefone: tel, em: quando || new Date().toISOString() } }),
    });
  } catch (err) { /* repetido ou falhou: ignora */ }
}

/** Vistos das últimas 48h: Map keyId -> [{telefone, em}] */
export async function vistosRecentes() {
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_visto&select=campos&order=id.desc&limit=3000`).catch(() => []);
  const limite = Date.now() - 48 * 3600 * 1000;
  const m = new Map();
  for (const l of linhas || []) {
    const c = l.campos || {};
    if (!c.keyId || new Date(c.em).getTime() < limite) continue;
    if (!m.has(c.keyId)) m.set(c.keyId, []);
    m.get(c.keyId).push({ telefone: c.telefone, em: c.em });
  }
  return m;
}

/** Postagens (status_post) das últimas 24h. */
export async function postagensRecentes() {
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_post&select=id,titulo,campos&order=id.desc&limit=50`).catch(() => []);
  const limite = Date.now() - 24 * 3600 * 1000;
  return (linhas || []).filter((l) => l.campos && new Date(l.campos.criadoEm).getTime() >= limite).map((l) => ({ postId: l.titulo, ...l.campos }));
}

/** Apaga (para todos) cada cópia do meu status e limpa os registros. */
export async function apagarMeusStatus(ids, postId) {
  if (postId) { const { cancelarFilaDaPostagem } = await import('./status-fila.js'); await cancelarFilaDaPostagem(postId); }
  let ok = 0;
  const apagarUm = async (id) => {
    const r = await fetch(`${EVOLUTION_API_URL}/chat/deleteMessageForEveryone/${INSTANCE_NAME}`, {
      method: 'DELETE', headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, remoteJid: 'status@broadcast', fromMe: true }), signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (r?.ok) ok += 1; else console.warn('[status] não apagou', id, r?.status);
    await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&titulo=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
  };
  // 8 de cada vez: rápido sem sobrecarregar a Evolution.
  for (let i = 0; i < ids.length; i += 8) await Promise.all(ids.slice(i, i + 8).map(apagarUm));
  if (postId) await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_post&titulo=eq.${encodeURIComponent(postId)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
  // Lembra que foram apagados, para não voltarem na lista mesmo se a Evolution ainda devolver as cópias.
  if (ok > 0) await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'status_apagado', titulo: postId || ids[0], conteudo: '', status: 'approved', campos: { ids, em: new Date().toISOString() } }) }).catch(() => null);
  console.log(`[status] apagados ${ok}/${ids.length}`);
  return ok;
}

/** Ids dos meus status que o CRM apagou (últimas 48h). */
export async function idsApagadosPeloCrm() {
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_apagado&select=campos&order=id.desc&limit=100`).catch(() => []);
  return new Set((linhas || []).flatMap((l) => l.campos?.ids || []));
}
