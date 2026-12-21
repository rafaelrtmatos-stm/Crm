// Webhook da Meta — recebe as mensagens do Messenger (Pagina do Facebook) e do Direct do
// Instagram, mais os comentarios das publicacoes, e grava tudo no mesmo lugar do WhatsApp:
//   - Mensagens (DM)  -> crm_messages (channel 'Facebook' | 'Instagram') + lead em `leads`
//     com phone = ID da pessoa na rede (PSID/IGSID). A tela de Conversas ja trata canais que
//     nao sao WhatsApp lendo 100% de crm_messages, entao a conversa aparece la sem truque.
//   - Comentarios     -> robozinho_knowledge tipo 'meta_comentario' (fila pra responder pela
//     tela de Integracoes / rota send acao responderComentario).
//
// Configuracao no painel do app da Meta (developers.facebook.com):
//   Webhooks > Callback URL: https://<dominio-do-crm>/api/meta-webhook
//   Verify token: o valor de META_VERIFY_TOKEN (padrao em api/_lib/meta-config.js)
//   Assinar: Page -> messages + feed + message_deliveries + message_reads;
//            Instagram -> messages + comments + message_deliveries + message_reads.
// Assinatura X-Hub-Signature-256 e conferida quando META_APP_SECRET esta configurado.
import crypto from 'node:crypto';
import { SUPABASE_URL, COMPANY_ID, META_APP_SECRET, META_VERIFY_TOKEN, carregarConfigMeta, graph } from './meta-config.js';
import { supabaseHeaders } from './whatsapp-config.js';
import { espelharFotoNoStorage } from './foto-perfil-storage.js';

const ROTULO_MIDIA = { image: '📷 Foto', video: '🎥 Vídeo', audio: '🎵 Áudio', file: '📎 Arquivo' };

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

// Nome de exibicao de um nome que e so o ID (placeholder): vale buscar o nome real no perfil.
const nomeEhId = (n, id) => !n || String(n).trim() === String(id) || /^[\d\s()+-]+$/.test(String(n));

async function nomeDoPerfil(id, canal, cfg) {
  try {
    if (canal === 'Instagram') {
      const d = await graph(`${id}?fields=name,username,profile_pic`, { token: cfg.pageToken });
      return { nome: d?.name || (d?.username ? `@${d.username}` : null), foto: d?.profile_pic || null };
    }
    const d = await graph(`${id}?fields=name,profile_pic`, { token: cfg.pageToken });
    return { nome: d?.name || null, foto: d?.profile_pic || null };
  } catch { return { nome: null, foto: null }; }
}

async function garantirLead({ psid, nome, canal, texto, quando, direcao = 'incoming' }) {
  const rows = await rest(`leads?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(psid)}&select=id,full_name,waiting_since,photo_url&limit=1`).catch(() => []);
  if (rows?.[0]) {
    const lead = rows[0];
    // Eco (resposta nossa por fora do CRM) atualiza a ultima mensagem como outgoing
    // e limpa a espera — sem fingir que o cliente escreveu de novo.
    const corpo = direcao === 'outgoing'
      ? {
        last_message_at: quando, last_message_text: String(texto || '').slice(0, 300), last_message_direction: 'outgoing',
        waiting_since: null, unread: false, archived: false, updated_at: new Date().toISOString(),
      }
      : {
        last_message_at: quando, last_message_text: String(texto || '').slice(0, 300), last_message_direction: 'incoming',
        last_client_message_at: quando, last_client_message_text: String(texto || '').slice(0, 300),
        waiting_since: lead.waiting_since || quando, unread: true, archived: false, updated_at: new Date().toISOString(),
      };
    if (nome && nomeEhId(lead.full_name, psid)) { corpo.full_name = nome; corpo.whatsapp_name = nome; corpo.contact_name = nome; corpo.first_name = nome.split(' ')[0]; }
    await rest(`leads?id=eq.${lead.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(corpo) }).catch(() => null);
    return { id: lead.id, photoUrl: lead.photo_url || null };
  }
  // Lead novo: entra na etapa inicial do funil padrao, igual a chegada do WhatsApp.
  let funnelId = null; let stageId = null;
  try {
    const funis = await rest(`funnels?company_id=eq.${COMPANY_ID}&select=id,is_default&order=created_at.asc`);
    const padrao = (funis || []).find((f) => f.is_default) || (funis || [])[0];
    if (padrao) {
      funnelId = padrao.id;
      const etapas = await rest(`funnel_stages?funnel_id=eq.${padrao.id}&select=id,is_initial,order&order=order.asc`);
      stageId = (etapas || []).find((e) => e.is_initial)?.id || (etapas || [])[0]?.id || null;
    }
  } catch { /* sem funil: lead nasce sem etapa, ajustavel na tela */ }
  const nomeFinal = nome || `Cliente ${canal}`;
  const corpoNovo = {
    company_id: COMPANY_ID, phone: psid, full_name: nomeFinal, whatsapp_name: nomeFinal, contact_name: nomeFinal,
    first_name: nomeFinal.split(' ')[0], last_name: nomeFinal.split(' ').slice(1).join(' ') || '',
    source_type: canal, status: 'ENTRADA', funnel_id: funnelId, funnel_stage_id: stageId, estimated_value: 0,
    last_message_at: quando, last_message_text: String(texto || '').slice(0, 300), last_message_direction: direcao,
    unread: direcao === 'incoming',
  };
  if (direcao === 'incoming') {
    corpoNovo.last_client_message_at = quando;
    corpoNovo.last_client_message_text = String(texto || '').slice(0, 300);
    corpoNovo.waiting_since = quando;
  }
  const r = await rest('leads', {
    method: 'POST', headers: { Prefer: 'return=representation' },
    body: JSON.stringify(corpoNovo),
  }).catch(() => null);
  return { id: r?.[0]?.id || null, photoUrl: null };
}

// Midia recebida da Meta: a URL do CDN expira (igual a do WhatsApp), entao o arquivo
// e copiado pro Storage do CRM (bucket whatsapp-media, pasta meta/) e a URL gravada
// passa a ser a publica do Storage. Segue o mesmo padrao do status-captura. Se
// qualquer passo falhar (arquivo grande demais, rede, upload), mantem a URL original:
// melhor uma midia que expira do que nenhuma midia.
const EXT_POR_TIPO = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' };
async function espelharMidiaMeta(mid, urlOriginal) {
  try {
    const r = await fetch(urlOriginal, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const tipo = (r.headers.get('content-type') || '').split(';')[0].trim();
    if (Number(r.headers.get('content-length') || 0) > 25 * 1024 * 1024) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 25 * 1024 * 1024) return null;
    const caminho = `meta/${COMPANY_ID}/${mid || Date.now()}.${EXT_POR_TIPO[tipo] || 'bin'}`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/whatsapp-media/${caminho}`, {
      method: 'POST',
      headers: supabaseHeaders({ 'Content-Type': tipo || 'application/octet-stream', 'x-upsert': 'true' }),
      body: buf, signal: AbortSignal.timeout(20000),
    });
    if (!up.ok) return null;
    const publica = `${SUPABASE_URL}/storage/v1/object/public/whatsapp-media/${caminho}`;
    const confere = await fetch(publica, { method: 'HEAD', signal: AbortSignal.timeout(8000) }).catch(() => null);
    return confere?.ok ? publica : null;
  } catch { return null; }
}

async function gravarMensagem({ psid, nome, foto, canal, texto, mid, quando, mediaUrl, contentType, direcao = 'incoming', remetente = null, deliveryStatus = null }) {
  const { id: leadId, photoUrl } = await garantirLead({ psid, nome, canal, texto, quando, direcao });
  // Foto de perfil: mesmo padrao do WhatsApp — busca uma vez, espelha no Storage
  // (a URL da Meta tambem expira) e grava em leads.photo_url, que e o que a tela
  // de Conversas usa pro avatar. So preenche se o lead ainda nao tiver foto.
  if (leadId && foto && !photoUrl) {
    try {
      const fotoFinal = (await espelharFotoNoStorage(psid, foto).catch(() => null)) || foto;
      await rest(`leads?id=eq.${leadId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ photo_url: fotoFinal }) }).catch(() => null);
    } catch { /* foto e enfeite: nunca pode travar a gravacao da mensagem */ }
  }
  let midiaFinal = mediaUrl || null;
  if (midiaFinal) { midiaFinal = (await espelharMidiaMeta(mid, midiaFinal)) || midiaFinal; }
  await rest('crm_messages', {
    method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({
      company_id: COMPANY_ID, lead_id: leadId, phone: psid, text: texto, direction: direcao,
      sender_name: remetente || nome || null, channel: canal, whatsapp_message_id: mid || null,
      media_url: midiaFinal, content_type: contentType || null, created_at: quando,
      ...(deliveryStatus ? { delivery_status: deliveryStatus } : {}),
    }),
  }).catch((e) => console.error('[meta-webhook] gravar mensagem:', e?.message || e));
  console.log('[meta-webhook] mensagem processada:', canal, psid, mid || '');
  try {
    const { sinalizarMensagemNova } = await import('./realtime-signal.js');
    await sinalizarMensagemNova(psid);
  } catch { /* sinal e otimizacao; a lista tambem atualiza por postgres_changes */ }
}

async function gravarComentario({ rede, commentId, postId, autorId, autorNome, texto, quando }) {
  if (!commentId || !texto) return;
  const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.meta_comentario&titulo=eq.${encodeURIComponent(commentId)}&select=id&limit=1`).catch(() => []);
  if (ja?.length) return;
  await rest('robozinho_knowledge', {
    method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      company_id: COMPANY_ID, tipo: 'meta_comentario', titulo: commentId, conteudo: texto, status: 'approved',
      campos: { rede, commentId, postId: postId || null, autorId: autorId || null, autorNome: autorNome || '', texto, criadoEm: quando, respondido: false },
    }),
  }).catch((e) => console.error('[meta-webhook] gravar comentario:', e?.message || e));
}

async function processarMessaging(ev, canal, cfg) {
  const msg = ev?.message;
  if (!msg) return;
  const anexo = Array.isArray(msg.attachments) ? msg.attachments[0] : null;
  const tipoAnexo = anexo?.type || null;
  const texto = msg.text || (tipoAnexo ? (ROTULO_MIDIA[tipoAnexo] || '📎 Arquivo') : '');
  if (!texto && !anexo) return;
  const quando = ev.timestamp ? new Date(ev.timestamp).toISOString() : new Date().toISOString();

  if (msg.is_echo) {
    // Eco: mensagem NOSSA enviada por outra superficie (app do Instagram/Messenger
    // no celular, por exemplo). Grava como outgoing pra conversa do CRM ficar
    // completa. O envio feito pelo proprio CRM tambem gera eco, mas ele ja foi
    // gravado com o mesmo mid e o ignore-duplicates descarta a copia.
    const psid = String(ev?.recipient?.id || '');
    if (!psid) return;
    await gravarMensagem({
      psid, nome: null, foto: null, canal, texto, mid: msg.mid || null, quando,
      mediaUrl: anexo?.payload?.url || null, contentType: tipoAnexo,
      direcao: 'outgoing', remetente: cfg.pageName || null, deliveryStatus: 'delivered',
    });
    return;
  }

  const psid = String(ev?.sender?.id || '');
  if (!psid) return;
  // Nome/foto so sao buscados no Graph quando o lead e novo ou esta incompleto —
  // buscar a cada mensagem deixava a chegada lenta e gastava a cota da API.
  let nome = null; let foto = null;
  const existente = await rest(`leads?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(psid)}&select=full_name,photo_url&limit=1`).catch(() => []);
  const leadAtual = existente?.[0];
  if (!leadAtual || nomeEhId(leadAtual.full_name, psid) || !leadAtual.photo_url) {
    ({ nome, foto } = await nomeDoPerfil(psid, canal, cfg));
  }
  await gravarMensagem({
    psid, nome, foto, canal, texto, mid: msg.mid || null, quando,
    mediaUrl: anexo?.payload?.url || null, contentType: tipoAnexo,
  });
}

// Eventos de entrega/leitura (message_deliveries / message_reads): sobem o
// delivery_status das nossas mensagens ate a marca d'agua do evento — e o que
// acende os tiques na tela de Conversas, igual ao WhatsApp.
async function processarEntrega(ev) {
  const psid = String(ev?.sender?.id || '');
  const marca = ev?.read?.watermark || ev?.delivery?.watermark;
  if (!psid || !marca) return;
  const ate = new Date(marca).toISOString();
  const base = `crm_messages?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(psid)}&direction=eq.outgoing&created_at=lte.${encodeURIComponent(ate)}`;
  if (ev.read) {
    await rest(`${base}&or=(delivery_status.is.null,delivery_status.neq.read)`, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ delivery_status: 'read', delivered_at: ate, read_at: ate }),
    }).catch((e) => console.error('[meta-webhook] marcar lidas:', e?.message || e));
  } else if (ev.delivery) {
    await rest(`${base}&or=(delivery_status.is.null,delivery_status.eq.sent)`, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ delivery_status: 'delivered', delivered_at: ate }),
    }).catch((e) => console.error('[meta-webhook] marcar entregues:', e?.message || e));
  }
}

export default async function handler(req, res) {
  // Verificacao do webhook (a Meta chama com GET ao salvar a Callback URL no painel).
  if (req.method === 'GET') {
    const mode = req.query?.['hub.mode'];
    const token = req.query?.['hub.verify_token'];
    const challenge = req.query?.['hub.challenge'];
    if (mode === 'subscribe' && token === META_VERIFY_TOKEN) { res.status(200).send(String(challenge || '')); return; }
    res.status(403).json({ error: 'Verify token nao confere.' });
    return;
  }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

  const chunks = [];
  for await (const c of req) chunks.push(c);
  const bruto = Buffer.concat(chunks);
  if (META_APP_SECRET) {
    const esperada = 'sha256=' + crypto.createHmac('sha256', META_APP_SECRET).update(bruto).digest('hex');
    const recebida = String(req.headers['x-hub-signature-256'] || '');
    const confere = recebida.length === esperada.length && crypto.timingSafeEqual(Buffer.from(esperada), Buffer.from(recebida));
    if (!confere) {
      console.error('[meta-webhook] assinatura invalida — evento recusado');
      res.status(401).json({ error: 'Assinatura invalida.' });
      return;
    }
  }
  let body = null;
  try { body = JSON.parse(bruto.toString('utf8')); } catch { res.status(400).json({ error: 'JSON invalido.' }); return; }

  // Processa ANTES de responder: na Vercel, depois que a resposta sai, a funcao e
  // encerrada/congelada e o trabalho que sobrou nao executa — foi assim que os eventos
  // de 21/12 (testes 4 e 5) foram aceitos com 200 mas nunca gravados (a invocacao
  // quente durou 27 ms). O webhook do WhatsApp ja segue esta ordem: grava tudo e so
  // responde no fim. Erro de processamento e registrado no log e a resposta continua
  // 200, pra Meta nao reenviar o mesmo evento.
  try {
    console.log('[meta-webhook] evento recebido:', body.object, 'entries:', (body?.entry || []).length);
    const cfg = await carregarConfigMeta();
    for (const entry of body?.entry || []) {
      if (body.object === 'page') {
        for (const ev of entry.messaging || []) {
          if (ev?.message) await processarMessaging(ev, 'Facebook', cfg);
          else if (ev?.read || ev?.delivery) await processarEntrega(ev);
        }
        for (const ch of entry.changes || []) {
          const v = ch.value || {};
          if (ch.field === 'feed' && v.item === 'comment' && v.verb === 'add' && v.comment_id) {
            await gravarComentario({ rede: 'facebook', commentId: String(v.comment_id), postId: String(v.post_id || ''), autorId: String(v.from?.id || ''), autorNome: v.from?.name || '', texto: String(v.message || ''), quando: v.created_time ? new Date(v.created_time * 1000).toISOString() : new Date().toISOString() });
          }
        }
      } else if (body.object === 'instagram') {
        for (const ev of entry.messaging || []) {
          if (ev?.message) await processarMessaging(ev, 'Instagram', cfg);
          else if (ev?.read || ev?.delivery) await processarEntrega(ev);
        }
        for (const ch of entry.changes || []) {
          const v = ch.value || {};
          if (ch.field === 'comments' && v.id) {
            await gravarComentario({ rede: 'instagram', commentId: String(v.id), postId: String(v.media?.id || ''), autorId: String(v.from?.id || ''), autorNome: v.from?.username || '', texto: String(v.text || ''), quando: new Date().toISOString() });
          }
        }
      }
    }
  } catch (err) {
    console.error('[meta-webhook] erro processando evento:', err?.message || err);
  }
  res.status(200).send('EVENT_RECEIVED');
}
