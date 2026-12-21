// Endpoint UNICO da integracao Meta (Facebook Messenger + Instagram Direct + comentarios).
// Existe por causa do limite do plano Hobby da Vercel: no maximo 12 Serverless Functions.
// Os 3 enderecos publicos continuam os mesmos, via rewrites no vercel.json:
//   /api/meta-webhook  -> /api/meta?rota=webhook   (a Meta chama; verify token + eventos)
//   /api/meta-send     -> /api/meta?rota=send      (CRM envia DM / responde comentario)
//   /api/meta-connect  -> /api/meta?rota=connect   (tela Integracoes conecta a Pagina)
//   /api/meta-oauth-*  -> rotas oauth-*           (conectar por LOGIN do Facebook, sem colar token)
//   /api/meta-exclusao -> /api/meta?rota=exclusao (callback de exclusao de dados da Meta)
// A logica de cada rota vive em api/_lib/meta-*-handler.js (arquivo em _lib nao vira funcao).
import handlerWebhook from './_lib/meta-webhook-handler.js';
import handlerSend from './_lib/meta-send-handler.js';
import handlerConnect from './_lib/meta-connect-handler.js';
import handlerOAuth from './_lib/meta-oauth-handler.js';

// bodyParser desligado porque o webhook precisa do corpo CRU pra conferir a assinatura
// X-Hub-Signature-256. Pras rotas send/connect, o JSON e lido aqui e entregue em req.body,
// do mesmo jeito que o parser padrao entregava.
export const config = { api: { bodyParser: false } };

async function lerBruto(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const ROTAS_OAUTH = ['oauth-url', 'oauth-callback', 'oauth-paginas', 'oauth-escolher', 'exclusao'];

export default async function handler(req, res) {
  const rota = String(req.query?.rota || '');
  if (rota === 'webhook') return handlerWebhook(req, res);
  if (rota === 'send' || rota === 'connect' || ROTAS_OAUTH.includes(rota)) {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      // Guarda o corpo cru (a rota exclusao recebe form-urlencoded) e, se for JSON, ja
      // entrega parseado em req.body, do mesmo jeito que o parser padrao entregava.
      const bruto = (await lerBruto(req)).trim();
      req.rawBody = bruto;
      try { req.body = bruto ? JSON.parse(bruto) : {}; } catch { req.body = {}; }
    }
    if (rota === 'send') return handlerSend(req, res);
    if (rota === 'connect') return handlerConnect(req, res);
    return handlerOAuth(req, res);
  }
  res.status(404).json({ error: 'Rota Meta nao encontrada.' });
}
