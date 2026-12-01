// Ligação no WhatsApp (evento CALL da Evolution) → aviso no CRM.
// O CRM não atende a ligação (isso só no celular); ele AVISA: grava "📞 Ligação recebida" na conversa —
// o CRM aberto toca o som, mostra o cartão no canto superior esquerdo, cria a notificação do sino e sobe a
// conversa na lista. Quando para de tocar, marca delivery_status='call_ended' (o cartão some).
// Histórico: components/ligacao/HistoricoLigacoes.tsx (crm_messages com content_type='call').
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { normalizarTelefoneBR } from './phone.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[ligacao] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

// Na conversa e no sino fica só "Ligação recebida" (o horário vem da própria mensagem).
export const TEXTO_LIGACAO = (video) => `📞 Ligação ${video ? 'de vídeo ' : ''}recebida`;
const FIM = new Set(['accept', 'reject', 'timeout', 'terminate']);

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
      const existentes = await rest(`crm_messages?whatsapp_message_id=eq.${encodeURIComponent(idMsg)}&select=id,delivery_status&limit=1`);
      const existente = existentes?.[0];
      if (status === 'offer' || status === 'ringing') {
        if (existente) continue; // offer e ringing chegam os dois
        const quando = c.date ? new Date(typeof c.date === 'number' && c.date < 1e11 ? c.date * 1000 : c.date) : new Date();
        await rest('crm_messages', {
          method: 'POST', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            company_id: COMPANY_ID, phone, direction: 'incoming', channel: 'WhatsApp', content_type: 'call',
            text: TEXTO_LIGACAO(!!c.isVideo), whatsapp_message_id: idMsg, sender_name: '',
            created_at: Number.isFinite(quando.getTime()) ? quando.toISOString() : new Date().toISOString(),
          }),
        });
        console.log(`[CRM WEBHOOK] ligação recebida phone=***${phone.slice(-4)}`);
      } else if (existente && FIM.has(status) && existente.delivery_status !== 'call_ended') {
        // Só avisa o CRM que parou de tocar (o cartão some). O texto continua "Ligação recebida".
        await rest(`crm_messages?id=eq.${existente.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ delivery_status: 'call_ended' }) });
      }
    } catch (err) {
      console.warn('[CRM WEBHOOK] ligação:', err?.message || err);
    }
  }
}
