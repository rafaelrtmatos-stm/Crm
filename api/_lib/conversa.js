// "Fechar conversa" (igual ao Kommo): o lead continua na etapa em que está; só a CONVERSA é encerrada.
// A próxima mensagem do cliente conta como conversa nova (bots com gatilho "Nova conversa" — se estiverem
// ATIVOS — começam de novo). Usado pelo botão no chat, pela ação do bot e pelas regras das etapas.
//
// Onde fica: robozinho_knowledge tipo 'agente_estado' (titulo = telefone) → campos.conversaFechadaEm.
// O webhook limpa a marca quando o cliente manda a próxima mensagem (api/_lib/bots.js).

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { lerEstado, gravarEstado } from './agente.js';
import { normalizarTelefoneBR, variantesTelefoneBR } from './phone.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[conversa] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

/**
 * @param {string} phone  telefone do cliente (qualquer formato)
 * @param {{ pararBots?: boolean }} op  pararBots=false quando quem fecha é o próprio bot (ele segue o desenho dele)
 */
export async function fecharConversa(phone, { pararBots = true } = {}) {
  const dig = String(phone || '').replace(/\D/g, '');
  if (!dig) return false;
  const canon = normalizarTelefoneBR(dig);
  const variantes = [...new Set([dig, canon, ...variantesTelefoneBR(dig)])].filter(Boolean);
  const lista = variantes.map(encodeURIComponent).join(',');
  const agora = new Date().toISOString();

  if (pararBots) {
    await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.bot_sessao&titulo=in.(${lista})`, { method: 'DELETE' }).catch((e) => console.warn(e.message));
  }
  const estado = await lerEstado(canon).catch(() => null);
  await gravarEstado(canon, estado, { conversaFechadaEm: agora });
  // Sai da fila de "esperando resposta" (o lead NÃO muda de etapa nem é arquivado).
  await rest(`leads?company_id=eq.${COMPANY_ID}&phone=in.(${lista})&status=neq.EXCLUIDO`, {
    method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ waiting_since: null, unread: false }),
  }).catch((e) => console.warn(e.message));
  return true;
}
