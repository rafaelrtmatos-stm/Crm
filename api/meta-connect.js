// Conexao Meta da tela Integracoes — o token da Pagina fica SO no servidor (robozinho_knowledge
// tipo 'meta_config' ou env var META_PAGE_TOKEN). O navegador nunca recebe o token de volta:
//   GET    ?status=1 -> diz se esta conectado e QUAL pagina/IG (nome e @), sem expor o token
//   GET    ?comentarios=1 -> lista os comentarios capturados pelo webhook (mais novos primeiro)
//   POST   { pageToken, pageId? } -> valida o token na Graph API, descobre Pagina + IG ligado
//          a ela e guarda. O token colado pode ser o da Pagina ou um token de usuario com acesso
//          a ela — nesse caso trocamos pelo token DA PAGINA (o que nao expira a toa).
//   DELETE -> apaga a config salva (se o token vier de env var, avisa que ele continua valendo)
import { COMPANY_ID, SUPABASE_URL, META_VERIFY_TOKEN, carregarConfigMeta, salvarConfigMeta, graph } from './_lib/meta-config.js';
import { supabaseHeaders } from './_lib/whatsapp-config.js';
import { exigirUsuarioAutorizado } from './_lib/auth.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

export default async function handler(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  if (req.method === 'GET' && req.query?.comentarios) {
    const rows = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.meta_comentario&select=id,conteudo,campos,created_at&order=created_at.desc&limit=50`).catch(() => []);
    const comentarios = (rows || []).map((r) => ({ id: r.id, ...r.campos }));
    res.status(200).json({ ok: true, comentarios });
    return;
  }

  if (req.method === 'GET') {
    const cfg = await carregarConfigMeta();
    if (!cfg.pageToken) { res.status(200).json({ configurado: false, verifyToken: META_VERIFY_TOKEN }); return; }
    try {
      const pagina = await graph(`${cfg.pageId || 'me'}?fields=name,instagram_business_account{id,username}`, { token: cfg.pageToken });
      res.status(200).json({
        configurado: true,
        pageId: String(pagina?.id || cfg.pageId || ''),
        pageName: pagina?.name || cfg.pageName || '',
        igId: String(pagina?.instagram_business_account?.id || cfg.igId || ''),
        igUsername: pagina?.instagram_business_account?.username || cfg.igUsername || '',
        origemEnv: cfg.origemEnv,
        verifyToken: META_VERIFY_TOKEN,
      });
    } catch (err) {
      res.status(200).json({ configurado: false, erro: String(err?.message || err), verifyToken: META_VERIFY_TOKEN });
    }
    return;
  }

  if (req.method === 'POST') {
    const tokenColado = String(req.body?.pageToken || '').trim();
    const pageIdPedido = String(req.body?.pageId || '').trim();
    if (!tokenColado) { res.status(400).json({ error: 'Cole o token de acesso da Página.' }); return; }
    try {
      // 1) O token e valido? /me diz de quem ele e (usuario ou a propria Pagina).
      const eu = await graph('me?fields=id,name', { token: tokenColado });
      let pagina = null;
      if (pageIdPedido) {
        pagina = await graph(`${pageIdPedido}?fields=id,name,access_token,instagram_business_account{id,username}`, { token: tokenColado });
      } else {
        // Sem pageId: se /me ja e uma Pagina, usa ela; senao pega a primeira Pagina do usuario.
        const souPagina = await graph(`${eu.id}?fields=category`, { token: tokenColado }).catch(() => null);
        if (souPagina && souPagina.category) {
          pagina = await graph(`${eu.id}?fields=id,name,access_token,instagram_business_account{id,username}`, { token: tokenColado });
        } else {
          const contas = await graph(`${eu.id}/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=25`, { token: tokenColado });
          pagina = (contas?.data || [])[0] || null;
          if ((contas?.data || []).length > 1 && !pagina) pagina = contas.data[0];
          if ((contas?.data || []).length > 1) {
            res.status(200).json({ ok: false, precisaEscolher: true, paginas: (contas.data || []).map((p) => ({ id: p.id, nome: p.name })), erro: 'Você tem acesso a mais de uma Página — escolha qual conectar.' });
            return;
          }
        }
      }
      if (!pagina?.id) throw new Error('Nenhuma Página encontrada para esse token.');
      const tokenPagina = pagina.access_token || tokenColado;
      const cfg = {
        pageToken: tokenPagina,
        pageId: String(pagina.id),
        pageName: pagina.name || '',
        igId: String(pagina.instagram_business_account?.id || ''),
        igUsername: pagina.instagram_business_account?.username || '',
        conectadoEm: new Date().toISOString(),
      };
      await salvarConfigMeta(cfg);
      res.status(200).json({ ok: true, pageId: cfg.pageId, pageName: cfg.pageName, igId: cfg.igId, igUsername: cfg.igUsername, temInstagram: !!cfg.igId });
    } catch (err) {
      res.status(502).json({ error: String(err?.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE') {
    const tinhaEnv = !!process.env.META_PAGE_TOKEN;
    await salvarConfigMeta(null).catch(() => null);
    res.status(200).json({ ok: true, aviso: tinhaEnv ? 'Config salva apagada, mas existe um META_PAGE_TOKEN nas variáveis de ambiente que continua valendo.' : null });
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}
