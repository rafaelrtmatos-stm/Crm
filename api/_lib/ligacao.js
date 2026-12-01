// Ligação no WhatsApp (evento CALL da Evolution) → aviso no CRM.
// O CRM não atende a ligação (isso só no celular); ele AVISA: grava uma mensagem "📞 ... está ligando"
// na conversa — o CRM aberto toca o som, mostra o aviso e sobe a conversa na lista (mesmo caminho de
// uma mensagem recebida). Quando a ligação acaba, o texto vira "atendida" / "recusada" / "perdida".
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { normalizarTelefoneBR } from './phone.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[ligacao] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

export const TEXTO_TOCANDO = (video) => `📞 Ligação de ${video ? 'vídeo' : 'voz'} no WhatsApp — tocando (atenda pelo celular)`;
const TEXTO_FIM = { accept: '📞 Ligação atendida', reject: '📞 Ligação recusada', timeout: '📞 Ligação perdida', terminate: '📞 Ligação perdida' };

/** body.data do evento CALL (objeto ou lista). Nunca lança erro. */
export async function tratarLigacao(dados) {
  const lista = Array.isArray(dados) ? dados : [dados].filter(Boolean);
  for (const c of lista) {
    try {
      if (c?.isGroup) continue;
      const jid = String(c?.from || c?.chatId || '');
      // @lid (número escondido pelo WhatsApp) não dá pra ligar a um cliente: só registra no log.
      if (!jid || jid.endsWith('@lid')) { console.log('[CRM WEBHOOK] ligação sem número de telefone (lid) — ignorada'); continue; }
      const phone = normalizarTelefoneBR(jid.replace(/@.*$/, '').replace(/\D/g, ''));
      if (!phone || !c?.id) continue;
      const idMsg = `call-${c.id}`;
      const status = String(c.status || '').toLowerCase();
      const existentes = await rest(`crm_messages?whatsapp_message_id=eq.${encodeURIComponent(idMsg)}&select=id,text&limit=1`);
      const existente = existentes?.[0];
      if (status === 'offer' || status === 'ringing') {
        if (existente) continue; // offer e ringing chegam os dois
        const quando = c.date ? new Date(typeof c.date === 'number' && c.date < 1e11 ? c.date * 1000 : c.date) : new Date();
        await rest('crm_messages', {
          method: 'POST', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            company_id: COMPANY_ID, phone, direction: 'incoming', channel: 'WhatsApp', content_type: 'call',
            text: TEXTO_TOCANDO(!!c.isVideo), whatsapp_message_id: idMsg, sender_name: '',
            created_at: Number.isFinite(quando.getTime()) ? quando.toISOString() : new Date().toISOString(),
          }),
        });
        console.log(`[CRM WEBHOOK] ligação recebida phone=***${phone.slice(-4)}`);
      } else if (existente && TEXTO_FIM[status]) {
        // "terminate" depois de atendida continua "atendida".
        if (status === 'terminate' && /atendida/.test(existente.text || '')) continue;
        await rest(`crm_messages?id=eq.${existente.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ text: TEXTO_FIM[status] }) });
        // A notificação do sino (criada pelo gatilho do banco) também deixa de dizer "tocando".
        await rest(`crm_notifications?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(phone)}&preview=like.*tocando*`, {
          method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ preview: TEXTO_FIM[status] }),
        }).catch(() => null);
      }
    } catch (err) {
      console.warn('[CRM WEBHOOK] ligação:', err?.message || err);
    }
  }
}
