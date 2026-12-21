// Endpoint UNICO da integracao Meta (Facebook Messenger + Instagram Direct + comentarios).
// Existe por causa do limite do plano Hobby da Vercel: no maximo 12 Serverless Functions.
// Os 3 enderecos publicos continuam os mesmos, via rewrites no vercel.json:
//   /api/meta-webhook  -> /api/meta?rota=webhook   (a Meta chama; verify token + eventos)
//   /api/meta-send     -> /api/meta?rota=send      (CRM envia DM / responde comentario)
//   /api/meta-connect  -> /api/meta?rota=connect   (tela Integracoes conecta a Pagina)
// A logica de cada rota vive em api/_lib/meta-*-handler.js (arquivo em _lib nao vira funcao).
import handlerWebhook from './_lib/meta-webhook-handler.js';
import handlerSend from './_lib/meta-send-handler.js';
import handlerConnect from './_lib/meta-connect-handler.js';

// bodyParser desligado porque o webhook precisa do corpo CRU pra conferir a assinatura
// X-Hub-Signature-256. Pras rotas send/connect, o JSON e lido aqui e entregue em req.body,
// do mesmo jeito que o parser padrao entregava.
export const config = { api: { bodyParser: false } };

async function lerJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const bruto = Buffer.concat(chunks).toString('utf8').trim();
  if (!bruto) return {};
  try { return JSON.parse(bruto); } catch { return {}; }
}

export default async function handler(req, res) {
  const rota = String(req.query?.rota || '');
  if (rota === 'webhook') return handlerWebhook(req, res);
  if (rota === 'send' || rota === 'connect') {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      req.body = await lerJson(req);
    }
    return rota === 'send' ? handlerSend(req, res) : handlerConnect(req, res);
  }
  res.status(404).json({ error: 'Rota Meta nao encontrada.' });
}
