// Notificação "push" (chega no celular/PC mesmo com o CRM FECHADO).
// Cada aparelho que ativou (Configurações → Notificações → "Ativar neste aparelho") fica guardado em
// robozinho_knowledge tipo 'push_inscricao' (titulo = endpoint; campos { inscricao, userId, userNome,
// podeVerMensagens, aparelho }). O servidor manda o aviso com as chaves VAPID (variáveis de ambiente
// VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT). Quem mostra é o public/sw.js (evento 'push').
// iPhone: só funciona com o CRM instalado na Tela de Início (iOS 16.4+).
import webpush from 'web-push';
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

const PUB = process.env.VAPID_PUBLIC_KEY || '';
const PRIV = process.env.VAPID_PRIVATE_KEY || '';
const SUBJ = process.env.VAPID_SUBJECT || 'mailto:contato@rafaartsgraphics.com.br';
export const pushConfigurado = () => !!(PUB && PRIV);
export const chavePublicaPush = () => PUB;
if (pushConfigurado()) webpush.setVapidDetails(SUBJ, PUB, PRIV);

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[push] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

export async function salvarInscricao({ inscricao, userId, userNome, podeVerMensagens, ehAdmin, aparelho }) {
  const endpoint = String(inscricao?.endpoint || '');
  if (!endpoint || !inscricao?.keys?.p256dh || !inscricao?.keys?.auth) throw Object.assign(new Error('Inscrição inválida.'), { status: 400 });
  const campos = { inscricao, userId: userId || null, userNome: userNome || '', podeVerMensagens: podeVerMensagens !== false, ehAdmin: !!ehAdmin, aparelho: String(aparelho || '').slice(0, 120), atualizadoEm: new Date().toISOString() };
  const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.push_inscricao&titulo=eq.${encodeURIComponent(endpoint)}&select=id&limit=1`);
  if (ja?.[0]) await rest(`robozinho_knowledge?id=eq.${ja[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos, updated_at: new Date().toISOString() }) });
  else await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'push_inscricao', titulo: endpoint, conteudo: '', campos, status: 'approved' }) });
}

/**
 * Permissão da etapa do funil de um lead (pelo id da etapa ou pelo telefone da conversa), no
 * formato que `enviarPush` entende em `restricaoEtapa`. Devolve null quando não há restrição
 * (sem etapa, etapa 'todos' ou consulta falhou) — nesse caso o push segue o comportamento normal.
 */
export async function restricaoEtapaDoLead({ stageId = null, phone = null } = {}) {
  try {
    let sid = stageId;
    if (!sid && phone) {
      const l = await rest(`leads?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(String(phone))}&select=funnel_stage_id&limit=1`).catch(() => null);
      sid = l?.[0]?.funnel_stage_id || null;
    }
    if (!sid) return null;
    const e = await rest(`funnel_stages?id=eq.${encodeURIComponent(String(sid))}&select=visibilidade,allowed_users&limit=1`).catch(() => null);
    const etapa = e?.[0];
    if (!etapa || !etapa.visibilidade || etapa.visibilidade === 'todos') return null;
    return { visibilidade: etapa.visibilidade, allowed_users: Array.isArray(etapa.allowed_users) ? etapa.allowed_users : [] };
  } catch {
    return null;
  }
}

export async function removerInscricao(endpoint) {
  if (!endpoint) return;
  await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.push_inscricao&titulo=eq.${encodeURIComponent(endpoint)}`, { method: 'DELETE' }).catch(() => null);
}

/**
 * Manda para todos os aparelhos inscritos. `tag` agrupa (a 2ª notificação com a mesma tag substitui a 1ª).
 * `soQuemVeMensagens`: só para usuários com acesso a Mensagens. `apenasEndpoint`: teste de um aparelho.
 * `restricaoEtapa`: permissão da ETAPA do funil do lead da conversa ({ visibilidade, allowed_users },
 * a mesma configuração das configurações do funil). Etapa 'admin_only'/'restrito' = o push só vai
 * para aparelhos de administrador/master ou de usuário liberado na etapa (id ou nome em allowed_users);
 * inscrição antiga sem a marca de admin conta como NÃO admin (não vaza). Sem restrição/'todos', nada muda.
 * Nunca lança erro. Devolve quantos receberam.
 */
export async function enviarPush({ titulo, corpo, tag, phone = null, tipo = 'mensagem', soQuemVeMensagens = true, apenasEndpoint = null, agendamentoId = null, restricaoEtapa = null }) {
  if (!pushConfigurado()) return 0;
  try {
    const filtro = apenasEndpoint ? `&titulo=eq.${encodeURIComponent(apenasEndpoint)}` : '';
    const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.push_inscricao${filtro}&select=id,titulo,campos&limit=200`);
    let alvo = (linhas || []).filter((l) => l.campos?.inscricao && (!soQuemVeMensagens || l.campos.podeVerMensagens !== false));
    const vis = String(restricaoEtapa?.visibilidade || 'todos');
    if (restricaoEtapa && vis !== 'todos') {
      const allowed = Array.isArray(restricaoEtapa.allowed_users) ? restricaoEtapa.allowed_users : [];
      alvo = alvo.filter((l) => {
        if (l.campos?.ehAdmin === true) return true;
        if (vis === 'admin_only') return false;
        return allowed.includes(l.campos?.userId) || (!!l.campos?.userNome && allowed.includes(l.campos.userNome));
      });
    }
    const dados = JSON.stringify({ titulo, corpo, tag, phone, tipo, agendamentoId });
    let ok = 0;
    await Promise.all(alvo.map(async (l) => {
      try {
        await webpush.sendNotification(l.campos.inscricao, dados, { TTL: tipo === 'ligacao' ? 60 : tipo === 'tarefa' ? 6 * 3600 : 3600, urgency: 'high', topic: String(tag || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined });
        ok++;
      } catch (err) {
        // 404/410 = aparelho desinstalou ou tirou a permissão: apaga a inscrição.
        if (err?.statusCode === 404 || err?.statusCode === 410) await rest(`robozinho_knowledge?id=eq.${l.id}`, { method: 'DELETE' }).catch(() => null);
        else console.warn('[push] falha ao enviar:', err?.statusCode || '', err?.body || err?.message || err);
      }
    }));
    return ok;
  } catch (err) {
    console.warn('[push] erro:', err?.message || err);
    return 0;
  }
}
