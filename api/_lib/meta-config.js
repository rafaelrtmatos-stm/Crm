// Configuracao central da integracao Meta (Facebook Messenger + Instagram Direct + comentarios).
// O token da Pagina NUNCA vai pro navegador: ele fica so no servidor, vindo de variavel de
// ambiente (META_PAGE_TOKEN) ou do registro guardado pela tela Integracoes (rota connect do api/meta.js)
// em robozinho_knowledge tipo 'meta_config'. As rotas meta-* importam tudo daqui.
import { SUPABASE_URL, SUPABASE_ANON_KEY, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

export { SUPABASE_URL, SUPABASE_ANON_KEY, COMPANY_ID };
export const META_APP_ID = process.env.META_APP_ID || '';
export const META_APP_SECRET = process.env.META_APP_SECRET || '';
// Token que o Rafael digita no painel do app da Meta (Webhooks > Callback URL). Pode trocar
// pela env var META_VERIFY_TOKEN; o padrao abaixo e o que a tela Integracoes mostra pra ele.
export const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || 'rafa-arts-meta-2026';
export const GRAPH_BASE = 'https://graph.facebook.com/v21.0';

const rest = async (caminho, init = {}) => {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};

let cacheCfg = null; // { em, cfg } — config muda pouco; 60s de cache economiza leitura por webhook.
/** Le a config salva (banco) e mistura com as env vars (env var tem prioridade no token). */
export async function carregarConfigMeta() {
  if (cacheCfg && Date.now() - cacheCfg.em < 60_000) return cacheCfg.cfg;
  let salva = {};
  try {
    const rows = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.meta_config&select=campos&limit=1`);
    salva = rows?.[0]?.campos || {};
  } catch { /* sem registro ainda: vale so a env var */ }
  const cfg = {
    pageToken: process.env.META_PAGE_TOKEN || salva.pageToken || '',
    pageId: process.env.META_PAGE_ID || salva.pageId || '',
    igId: process.env.META_IG_ID || salva.igId || '',
    pageName: salva.pageName || '',
    igUsername: salva.igUsername || '',
    origemEnv: !!process.env.META_PAGE_TOKEN,
  };
  cacheCfg = { em: Date.now(), cfg };
  return cfg;
}

/** Salva (ou limpa, com null) a config vinda da tela Integracoes. */
export async function salvarConfigMeta(nova) {
  cacheCfg = null;
  const rows = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.meta_config&select=id&limit=1`).catch(() => []);
  if (rows?.[0]) {
    if (nova === null) { await rest(`robozinho_knowledge?id=eq.${rows[0].id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }); return; }
    await rest(`robozinho_knowledge?id=eq.${rows[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos: nova }) });
    return;
  }
  if (nova === null) return;
  await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'meta_config', titulo: 'meta', conteudo: '', status: 'approved', campos: nova }) });
}

/** Chamada a Graph API ja com o erro REAL da Meta na mensagem (nada de erro generico escondido). */
export async function graph(caminho, { method = 'GET', token, body } = {}) {
  const r = await fetch(`${GRAPH_BASE}/${caminho}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok) {
    const e = d?.error || {};
    throw new Error(`Meta recusou (${e.code || r.status}): ${e.message || 'erro sem mensagem'}${e.error_subcode ? ` [sub ${e.error_subcode}]` : ''}`);
  }
  return d;
}
