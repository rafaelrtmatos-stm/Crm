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
    const telefone = deMim ? 'eu' : autorDoStatus(msg);
    if (!telefone) return;
    const node = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m;
    const tipo = node.imageMessage ? 'image' : node.videoMessage ? 'video' : node.audioMessage ? 'audio' : 'text';
    const texto = node.conversation || node.extendedTextMessage?.text || node.imageMessage?.caption || node.videoMessage?.caption || '';
    if (tipo === 'text' && !texto) return; // só chave de criptografia, sem conteúdo
    const cor = node.extendedTextMessage?.backgroundArgb;
    const corFundo = typeof cor === 'number' ? `#${(cor >>> 0).toString(16).padStart(8, '0').slice(2)}` : null;
    const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&titulo=eq.${encodeURIComponent(id)}&select=id&limit=1`).catch(() => []);
    if (ja?.[0]) return;
    const mediaUrl = tipo === 'text' ? null : await baixarMidia(msg, id, tipo);
    const item = {
      id, deMim, telefone, nome: deMim ? 'Meu status' : (String(msg?.pushName || '').trim() || null),
      tipo, texto, corFundo, mediaUrl,
      criadoEm: timestampParaIso(msg?.messageTimestamp) || new Date().toISOString(),
    };
    await rest('robozinho_knowledge', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'status_wa', titulo: id, conteudo: '', campos: item, status: 'approved' }),
    });
    console.log(`[status-captura] status ${tipo} de ${deMim ? 'mim' : `***${telefone.slice(-4)}`} guardado${mediaUrl ? ' (com mídia)' : ''}`);
  } catch (err) {
    console.warn('[status-captura] erro:', err?.message || err);
  }
}

/** Status guardados das últimas 24h (e apaga os mais antigos que 2 dias). */
export async function statusGuardados() {
  const desde = Date.now() - 24 * 60 * 60 * 1000;
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&select=campos&order=id.desc&limit=400`).catch(() => []);
  const velho = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.status_wa&campos->>criadoEm=lt.${encodeURIComponent(velho)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
  return (linhas || []).map((l) => l.campos).filter((c) => c && c.id && new Date(c.criadoEm).getTime() >= desde);
}
