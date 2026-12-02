// Ligação no WhatsApp (evento CALL da Evolution) → aviso no CRM.
// O CRM não atende (isso só no celular); ele AVISA, mesmo com o celular desligado:
//   - robozinho_knowledge tipo 'ligacao' (titulo = id da ligação; campos { phone, lid, video, status, em, fimEm })
//     → o CRM aberto mostra o cartão "Ligação recebida" (App.tsx) e o histórico (HistoricoLigacoes.tsx).
//     Vale também para número oculto (@lid), aparecendo como "Número não identificado".
//   - Se o telefone for conhecido, também grava "📞 Ligação recebida" na conversa (crm_messages,
//     content_type 'call'): sobe a conversa e cria a notificação do sino.
// Número oculto (@lid): o WhatsApp novo esconde o telefone. Tenta descobrir pelo próprio evento ou pelo
// mapa lid → telefone aprendido das mensagens (aprenderLid, chamado pelo webhook).
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { normalizarTelefoneBR } from './phone.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[ligacao] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

export const TEXTO_LIGACAO = (video) => `📞 Ligação ${video ? 'de vídeo ' : ''}recebida`;
const FIM = new Set(['accept', 'reject', 'timeout', 'terminate']);
const soDigitos = (jid) => String(jid || '').replace(/@.*$/, '').replace(/\D/g, '');

// Guarda lid → telefone quando uma mensagem traz os dois (key.remoteJid @lid + remoteJidAlt/senderPn).
export async function aprenderLid(lidJid, telefoneJid) {
  const lid = soDigitos(lidJid);
  const phone = normalizarTelefoneBR(soDigitos(telefoneJid));
  if (!lid || !phone) return;
  const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.lid_telefone&titulo=eq.${lid}&select=id,conteudo&limit=1`).catch(() => null);
  if (ja?.[0]?.conteudo === phone) return;
  if (ja?.[0]) await rest(`robozinho_knowledge?id=eq.${ja[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ conteudo: phone, updated_at: new Date().toISOString() }) }).catch(() => null);
  else await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'lid_telefone', titulo: lid, conteudo: phone, campos: {}, status: 'approved' }) }).catch(() => null);
}

async function telefoneDaLigacao(c) {
  const jid = String(c?.from || c?.chatId || '');
  if (jid.endsWith('@s.whatsapp.net')) return { phone: normalizarTelefoneBR(soDigitos(jid)), lid: null };
  const lid = jid.endsWith('@lid') ? soDigitos(jid) : null;
  // Algumas versões mandam o telefone junto (nomes variam).
  for (const alt of [c?.callerPn, c?.fromPn, c?.from_pn, c?.senderPn, c?.phoneNumber, c?.remoteJidAlt, c?.chatIdAlt]) {
    if (alt && String(alt).includes('@s.whatsapp.net')) return { phone: normalizarTelefoneBR(soDigitos(alt)), lid };
  }
  if (lid) {
    const m = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.lid_telefone&titulo=eq.${lid}&select=conteudo&limit=1`).catch(() => null);
    if (m?.[0]?.conteudo) return { phone: m[0].conteudo, lid };
  }
  return { phone: null, lid };
}

/** body.data do evento CALL (objeto ou lista). Nunca lança erro. */
export async function tratarLigacao(dados) {
  const lista = Array.isArray(dados) ? dados : [dados].filter(Boolean);
  for (const c of lista) {
    try {
      if (c?.isGroup || !c?.id) continue;
      const status = String(c.status || '').toLowerCase();
      const registros = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.ligacao&titulo=eq.${encodeURIComponent(c.id)}&select=id,campos&limit=1`);
      const registro = registros?.[0];

      if (status === 'offer' || status === 'ringing') {
        if (registro) continue; // offer e ringing chegam os dois
        const { phone, lid } = await telefoneDaLigacao(c);
        if (!phone) console.log('[CRM WEBHOOK] ligação de número oculto — campos do evento:', Object.keys(c).join(','));
        const quando = c.date ? new Date(typeof c.date === 'number' && c.date < 1e11 ? c.date * 1000 : c.date) : new Date();
        const em = Number.isFinite(quando.getTime()) ? quando.toISOString() : new Date().toISOString();
        await rest('robozinho_knowledge', {
          method: 'POST', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'ligacao', titulo: String(c.id), conteudo: '', status: 'approved',
            campos: { phone, lid, video: !!c.isVideo, status: 'tocando', em } }),
        });
        if (phone) {
          await rest('crm_messages', {
            method: 'POST', headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              company_id: COMPANY_ID, phone, direction: 'incoming', channel: 'WhatsApp', content_type: 'call',
              text: TEXTO_LIGACAO(!!c.isVideo), whatsapp_message_id: `call-${c.id}`, sender_name: '', created_at: em,
            }),
          }).catch((err) => console.warn('[CRM WEBHOOK] ligação → conversa:', err?.message || err));
        }
        console.log(`[CRM WEBHOOK] ligação recebida ${phone ? `phone=***${phone.slice(-4)}` : '(número oculto)'}`);
      } else if (registro && FIM.has(status) && registro.campos?.status !== 'encerrada') {
        // Parou de tocar: o cartão some. O texto continua "Ligação recebida".
        await rest(`robozinho_knowledge?id=eq.${registro.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ campos: { ...registro.campos, status: 'encerrada', fimEm: new Date().toISOString() }, updated_at: new Date().toISOString() }) });
        await rest(`crm_messages?whatsapp_message_id=eq.${encodeURIComponent(`call-${c.id}`)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ delivery_status: 'call_ended' }) }).catch(() => null);
      }
    } catch (err) {
      console.warn('[CRM WEBHOOK] ligação:', err?.message || err);
    }
  }
}
