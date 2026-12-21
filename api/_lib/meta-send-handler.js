// Envio pelos canais Meta — chamado pela tela de Conversas (canal Instagram/Facebook) e pela
// fila de comentarios. Envia pela Graph API e SO DEPOIS grava em crm_messages (mesma regra do
// WhatsApp: clicar em enviar nao basta, quem manda e a confirmacao da Meta). Se a Meta recusar,
// devolve o erro REAL dela (codigo + mensagem) pra tela mostrar — nada de erro generico.
import { SUPABASE_URL, COMPANY_ID, carregarConfigMeta, graph } from './meta-config.js';
import { supabaseHeaders } from './whatsapp-config.js';
import { exigirUsuarioAutorizado } from './auth.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const cfg = await carregarConfigMeta();
  if (!cfg.pageToken) { res.status(500).json({ error: 'Integração Meta não configurada — conecte a Página em Integrações antes de enviar.' }); return; }

  const b = req.body || {};

  // --- Responder um comentario (Facebook: POST /{comment-id}/comments; Instagram: /{comment-id}/replies)
  if (b.acao === 'responderComentario') {
    const commentId = String(b.commentId || '');
    const texto = String(b.texto || '').trim();
    if (!commentId || !texto) { res.status(400).json({ error: 'Faltou o comentário ou o texto da resposta.' }); return; }
    try {
      const rota = b.rede === 'instagram' ? `${commentId}/replies` : `${commentId}/comments`;
      const r = await graph(rota, { method: 'POST', token: cfg.pageToken, body: { message: texto } });
      const rows = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.meta_comentario&titulo=eq.${encodeURIComponent(commentId)}&select=id,campos&limit=1`).catch(() => []);
      if (rows?.[0]) {
        await rest(`robozinho_knowledge?id=eq.${rows[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos: { ...rows[0].campos, respondido: true, resposta: texto, respondidoEm: new Date().toISOString(), respostaId: r?.id || null } }) }).catch(() => null);
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: String(err?.message || err) });
    }
    return;
  }

  // --- Mensagem de DM (Messenger ou Direct do Instagram). `phone` aqui e o PSID/IGSID da pessoa.
  const psid = String(b.phone || '');
  const canal = b.canal === 'Instagram' ? 'Instagram' : 'Facebook';
  const texto = String(b.text || '').trim();
  const mediaUrl = typeof b.mediaUrl === 'string' ? b.mediaUrl : '';
  if (!psid || (!texto && !mediaUrl)) { res.status(400).json({ error: 'Faltou o destinatário ou a mensagem.' }); return; }

  try {
    const mensagem = mediaUrl
      ? { attachment: { type: b.mediaType === 'video' ? 'video' : 'image', payload: { url: mediaUrl, is_reusable: true } }, ...(texto ? {} : {}) }
      : { text: texto };
    // Instagram envia a partir da conta IG; Messenger, a partir da Pagina. O token e o da Pagina nos dois.
    const origem = canal === 'Instagram' ? (cfg.igId || 'me') : (cfg.pageId || 'me');
    const r = await graph(`${origem}/messages`, { method: 'POST', token: cfg.pageToken, body: { recipient: { id: psid }, messaging_type: 'RESPONSE', message: mensagem } });
    const quando = new Date().toISOString();
    let saved = false;
    try {
      await rest('crm_messages', {
        method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify({
          company_id: COMPANY_ID, lead_id: b.leadId || null, phone: psid, text: texto || (mediaUrl ? '📷 Foto' : ''),
          direction: 'outgoing', sender_name: b.senderName || null, channel: canal,
          whatsapp_message_id: r?.message_id || null, media_url: mediaUrl || null,
          content_type: mediaUrl ? (b.mediaType === 'video' ? 'video' : 'image') : null, created_at: quando,
        }),
      });
      saved = true;
      if (b.leadId) {
        await rest(`leads?id=eq.${b.leadId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ last_message_at: quando, last_message_text: (texto || '📷 Foto').slice(0, 300), last_message_direction: 'outgoing', waiting_since: null, updated_at: quando }) }).catch(() => null);
      }
    } catch (e) { console.error('[meta-send] envio ok, mas falhou gravar:', e?.message || e); }
    res.status(200).json({ ok: true, saved, messageId: r?.message_id || null, createdAt: quando });
  } catch (err) {
    const bruto = String(err?.message || err);
    // Erro mais comum da Meta: responder fora da janela de 24h da ultima mensagem
    // do cliente. Traduz pro atendente entender, em vez do texto cru da API.
    const foraDaJanela = /outside of allowed window|outside the allowed|2018278|24[ -]?hour/i.test(bruto);
    res.status(502).json({
      error: foraDaJanela
        ? 'Fora da janela de 24h: o Instagram/Messenger só permite responder até 24 horas depois da última mensagem do cliente. Quando ele mandar outra mensagem, a janela reabre.'
        : bruto,
    });
  }
}
