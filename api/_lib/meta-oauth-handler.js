// Conexao Meta por LOGIN (OAuth do Facebook) — alternativa ao token colado da tela Integracoes.
// Rotas (todas chegam aqui pelo dispatcher api/meta.js, via rewrites do vercel.json):
//   POST /api/meta-oauth-url       (autenticado) -> gera o state, guarda no banco e devolve a
//          URL do dialogo de login do Facebook pra tela abrir (window.location).
//   GET  /api/meta-oauth-callback  (publico) -> retorno do Facebook: confere e CONSOME o state,
//          troca code -> token de usuario -> token longo -> /me/accounts. Com 1 Pagina, salva a
//          config (mesmo formato da rota connect) e volta pra /?meta=conectado. Com varias,
//          guarda o pendente (tipo 'meta_oauth_pendente') e volta pra /?meta=escolher&chave=.
//   POST /api/meta-oauth-paginas   (autenticado) -> lista as Paginas do pendente (id + nome).
//   POST /api/meta-oauth-escolher  (autenticado) -> salva a config da Pagina escolhida e limpa
//          o pendente.
//   POST /api/meta-exclusao        (publico) -> callback de exclusao de dados da Meta: valida o
//          signed_request (HMAC-SHA256 com o App Secret), registra o pedido e devolve a URL da
//          pagina de privacidade + confirmation_code.
// O token NUNCA volta pro navegador: o pendente guarda os tokens das Paginas so no servidor e as
// rotas autenticadas devolvem apenas id + nome. Erros voltam pro painel via ?meta=erro&motivo=
// com texto curto e sanitizado (sem token, sem segredo).
import crypto from 'node:crypto';
import { SUPABASE_URL, COMPANY_ID, GRAPH_BASE, META_APP_ID, META_APP_SECRET, salvarConfigMeta } from './meta-config.js';
import { supabaseHeaders } from './whatsapp-config.js';
import { exigirUsuarioAutorizado } from './auth.js';

// O App ID e publico (aparece na URL de login). A env var META_APP_ID tem prioridade; o padrao
// e o app "Rafa Arts CRM" criado pro CRM.
const APP_ID = META_APP_ID || '1520802783336124';
const REDIRECT_URI = 'https://pro.rafaartsgraphics.com.br/api/meta-oauth-callback';
const URL_BASE = 'https://pro.rafaartsgraphics.com.br';
const ESCOPOS = 'pages_messaging,pages_read_engagement,pages_manage_metadata,pages_show_list,instagram_basic,instagram_manage_messages,instagram_manage_comments';
const STATE_VALE_MIN = 15;      // state do login: 15 min pra completar o fluxo
const PENDENTE_VALE_MIN = 30;   // escolha da Pagina pendente: 30 min

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

// Registros pequenos em robozinho_knowledge (mesmo padrao do meta_config): um por tipo+titulo.
async function lerRegistro(tipo, titulo) {
  const rows = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.${encodeURIComponent(tipo)}&titulo=eq.${encodeURIComponent(titulo)}&select=id,campos&limit=1`).catch(() => []);
  return rows?.[0] || null;
}
async function gravarRegistro(tipo, titulo, campos) {
  const atual = await lerRegistro(tipo, titulo);
  if (atual) {
    await rest(`robozinho_knowledge?id=eq.${atual.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos }) });
    return atual.id;
  }
  await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo, titulo, conteudo: '', status: 'approved', campos }) });
}
async function apagarRegistro(id) {
  if (id) await rest(`robozinho_knowledge?id=eq.${id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => null);
}

const minutosDesde = (iso) => (Date.now() - new Date(iso || 0).getTime()) / 60000;

// Troca de tokens no Graph: os parametros vao na query (o helper graph() usa Bearer, que nao
// serve pro /oauth/access_token). O erro REAL da Meta vai na mensagem, igual ao resto do sistema.
async function trocarToken(params) {
  const r = await fetch(`${GRAPH_BASE}/oauth/access_token?${new URLSearchParams(params).toString()}`, { signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.access_token) {
    const e = d?.error || {};
    throw new Error(`Meta recusou (${e.code || r.status}): ${e.message || 'erro sem mensagem'}`);
  }
  return d.access_token;
}

async function contasDoUsuario(tokenUsuario) {
  const r = await fetch(`${GRAPH_BASE}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=25`, {
    headers: { Authorization: `Bearer ${tokenUsuario}` }, signal: AbortSignal.timeout(20000),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok) {
    const e = d?.error || {};
    throw new Error(`Meta recusou (${e.code || r.status}): ${e.message || 'erro sem mensagem'}`);
  }
  return Array.isArray(d?.data) ? d.data : [];
}

// Salva a config no MESMO formato da rota connect (meta-connect-handler): token DA Pagina.
async function conectarPagina(pagina) {
  const cfg = {
    pageToken: pagina.access_token,
    pageId: String(pagina.id),
    pageName: pagina.name || '',
    igId: String(pagina.instagram_business_account?.id || ''),
    igUsername: pagina.instagram_business_account?.username || '',
    conectadoEm: new Date().toISOString(),
    viaLogin: true,
  };
  await salvarConfigMeta(cfg);
  return cfg;
}

// --- Rota oauth-url: comeca o login -------------------------------------------------------
async function rotaUrl(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;
  if (!META_APP_SECRET) {
    res.status(500).json({ error: 'O App Secret da Meta não está configurado no servidor (variável META_APP_SECRET). Sem ele o login não completa — por enquanto, conecte colando o token da Página.' });
    return;
  }
  const state = crypto.randomBytes(24).toString('hex');
  await gravarRegistro('meta_oauth_state', state, { criadoEm: new Date().toISOString() });
  const url = `https://www.facebook.com/v21.0/dialog/oauth?client_id=${APP_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&state=${state}&scope=${encodeURIComponent(ESCOPOS)}`;
  res.status(200).json({ ok: true, url });
}

// --- Rota oauth-callback: retorno do Facebook ---------------------------------------------
const motivoSeguro = (txt) => encodeURIComponent(
  String(txt || 'O login com o Facebook falhou.')
    .replace(/[^\p{L}\p{N} .,:;()\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'O login com o Facebook falhou.'
);
const voltar = (res, query) => { res.writeHead(302, { Location: `${URL_BASE}/?${query}` }); res.end(); };

async function rotaCallback(req, res) {
  const q = req.query || {};
  if (q.error) {
    voltar(res, `meta=erro&motivo=${motivoSeguro(q.error_description || q.error_reason || 'Login cancelado no Facebook.')}`);
    return;
  }
  const code = String(q.code || '');
  const state = String(q.state || '');
  if (!code || !state) { voltar(res, `meta=erro&motivo=${motivoSeguro('O Facebook não devolveu o código de login.')}`); return; }
  try {
    const reg = await lerRegistro('meta_oauth_state', state);
    if (!reg || minutosDesde(reg.campos?.criadoEm) > STATE_VALE_MIN) {
      if (reg) await apagarRegistro(reg.id);
      voltar(res, `meta=erro&motivo=${motivoSeguro('Sessão de login expirada ou inválida. Tente conectar de novo.')}`);
      return;
    }
    await apagarRegistro(reg.id); // state de uso unico: consome antes de seguir
    if (!META_APP_SECRET) throw new Error('App Secret da Meta não configurado no servidor (META_APP_SECRET).');

    const tokenCurto = await trocarToken({ client_id: APP_ID, client_secret: META_APP_SECRET, redirect_uri: REDIRECT_URI, code });
    const tokenLongo = await trocarToken({ grant_type: 'fb_exchange_token', client_id: APP_ID, client_secret: META_APP_SECRET, fb_exchange_token: tokenCurto });
    const paginas = await contasDoUsuario(tokenLongo);
    if (paginas.length === 0) throw new Error('Nenhuma Página encontrada nessa conta do Facebook.');

    if (paginas.length === 1) {
      await conectarPagina(paginas[0]);
      voltar(res, 'meta=conectado');
      return;
    }
    // Varias Paginas: guarda o pendente (tokens so no servidor) e manda escolher no painel.
    await gravarRegistro('meta_oauth_pendente', state, {
      criadoEm: new Date().toISOString(),
      paginas: paginas.map((p) => ({
        id: String(p.id), nome: p.name || '', access_token: p.access_token,
        igId: String(p.instagram_business_account?.id || ''), igUsername: p.instagram_business_account?.username || '',
      })),
    });
    voltar(res, `meta=escolher&chave=${encodeURIComponent(state)}`);
  } catch (err) {
    voltar(res, `meta=erro&motivo=${motivoSeguro(err?.message || err)}`);
  }
}

// --- Rotas oauth-paginas / oauth-escolher: concluir a escolha ------------------------------
async function lerPendente(chave) {
  if (!chave) return null;
  const reg = await lerRegistro('meta_oauth_pendente', String(chave));
  if (!reg) return null;
  if (minutosDesde(reg.campos?.criadoEm) > PENDENTE_VALE_MIN) { await apagarRegistro(reg.id); return null; }
  return reg;
}

async function rotaPaginas(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;
  const reg = await lerPendente(req.body?.chave);
  if (!reg) { res.status(410).json({ error: 'A escolha da Página expirou. Conecte de novo pelo botão de login.' }); return; }
  res.status(200).json({ ok: true, paginas: (reg.campos?.paginas || []).map((p) => ({ id: p.id, nome: p.nome })) });
}

async function rotaEscolher(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;
  const reg = await lerPendente(req.body?.chave);
  if (!reg) { res.status(410).json({ error: 'A escolha da Página expirou. Conecte de novo pelo botão de login.' }); return; }
  const escolhida = (reg.campos?.paginas || []).find((p) => String(p.id) === String(req.body?.pageId || ''));
  if (!escolhida) { res.status(400).json({ error: 'Página não encontrada nessa conta. Conecte de novo.' }); return; }
  const cfg = await conectarPagina({
    id: escolhida.id, name: escolhida.nome, access_token: escolhida.access_token,
    instagram_business_account: escolhida.igId ? { id: escolhida.igId, username: escolhida.igUsername } : null,
  });
  await apagarRegistro(reg.id);
  res.status(200).json({ ok: true, pageId: cfg.pageId, pageName: cfg.pageName, igId: cfg.igId, igUsername: cfg.igUsername, temInstagram: !!cfg.igId });
}

// --- Rota exclusao: callback de exclusao de dados da Meta ----------------------------------
const b64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

async function rotaExclusao(req, res) {
  if (!META_APP_SECRET) { res.status(500).json({ error: 'App Secret não configurado no servidor.' }); return; }
  let signed = String(req.body?.signed_request || '');
  if (!signed && typeof req.rawBody === 'string') {
    signed = new URLSearchParams(req.rawBody).get('signed_request') || '';
  }
  const [sigParte, payloadParte] = signed.split('.');
  if (!sigParte || !payloadParte) { res.status(400).json({ error: 'signed_request ausente ou malformado.' }); return; }
  const esperada = crypto.createHmac('sha256', META_APP_SECRET).update(payloadParte).digest();
  const recebida = b64url(sigParte);
  if (recebida.length !== esperada.length || !crypto.timingSafeEqual(recebida, esperada)) {
    res.status(400).json({ error: 'Assinatura do signed_request não confere.' });
    return;
  }
  let dados = {};
  try { dados = JSON.parse(b64url(payloadParte).toString('utf8')); } catch { /* payload ilegivel: registra mesmo assim */ }
  const confirmation_code = crypto.randomBytes(8).toString('hex');
  await gravarRegistro('meta_exclusao', confirmation_code, {
    userId: String(dados?.user_id || ''), recebidoEm: new Date().toISOString(), origem: 'callback_meta',
  }).catch(() => null);
  res.status(200).json({ url: `${URL_BASE}/politica-privacidade.html#exclusao`, confirmation_code });
}

export default async function handler(req, res) {
  const rota = String(req.query?.rota || '');
  if (rota === 'oauth-url' && req.method === 'POST') return rotaUrl(req, res);
  if (rota === 'oauth-callback' && req.method === 'GET') return rotaCallback(req, res);
  if (rota === 'oauth-paginas' && req.method === 'POST') return rotaPaginas(req, res);
  if (rota === 'oauth-escolher' && req.method === 'POST') return rotaEscolher(req, res);
  if (rota === 'exclusao' && req.method === 'POST') return rotaExclusao(req, res);
  res.status(404).json({ error: 'Rota OAuth Meta nao encontrada.' });
}
