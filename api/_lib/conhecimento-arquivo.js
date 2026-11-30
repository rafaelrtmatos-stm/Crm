// Robozinho Rafa — "Arquivos e links": lê o texto de um PDF enviado ou de uma página da internet e
// guarda em robozinho_knowledge (tipo 'arquivo') pra IA consultar nas respostas.
//
// POST /api/ai?rota=conhecimento-arquivo   (header x-user-id)
//   { tipo: 'link', url }                 -> baixa a página e tira o texto do HTML
//   { tipo: 'pdf', nome, base64 }         -> extrai o texto do PDF (biblioteca unpdf, sem binário nativo)
//   resposta: { ok: true, caracteres }
//
// Segurança: só usuário autorizado; link só http(s) e nunca pra endereço interno/privado (evita usar o
// servidor pra acessar a rede interna da Vercel).

import dns from 'node:dns/promises';
import net from 'node:net';
import { exigirUsuarioAutorizado } from './auth.js';
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

const MAX_TEXTO = 20000;            // caracteres guardados por arquivo
const MAX_DOWNLOAD = 3 * 1024 * 1024;
const MAX_PDF = 3 * 1024 * 1024;

function ipPrivado(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:');
}

async function urlPermitida(texto) {
  let url;
  try { url = new URL(texto); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(url.hostname)) return null;
  try {
    const enderecos = await dns.lookup(url.hostname, { all: true });
    if (!enderecos.length || enderecos.some((e) => ipPrivado(e.address))) return null;
  } catch {
    return null;
  }
  return url;
}

function htmlParaTexto(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function tituloDoHtml(html, url) {
  const m = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return (m ? htmlParaTexto(m[1]) : '') || url.hostname;
}

async function lerLink(texto) {
  const url = await urlPermitida(texto);
  if (!url) throw Object.assign(new Error('Link inválido ou não permitido.'), { status: 400 });
  // redirect manual: um redirecionamento poderia levar pra endereço interno sem passar pela checagem.
  const resp = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'Mozilla/5.0 (RafaArts CRM)' } });
  if (resp.status >= 300 && resp.status < 400) throw Object.assign(new Error('O link redireciona para outro endereço. Cole o endereço final.'), { status: 400 });
  if (!resp.ok) throw Object.assign(new Error(`O site respondeu com erro (${resp.status}).`), { status: 502 });
  const tipo = resp.headers.get('content-type') || '';
  const bytes = Buffer.from(await resp.arrayBuffer());
  if (bytes.length > MAX_DOWNLOAD) throw Object.assign(new Error('Página grande demais (limite de 3 MB).'), { status: 413 });
  if (/pdf/i.test(tipo)) return { titulo: decodeURIComponent(url.pathname.split('/').pop() || url.hostname), texto: await textoDoPdf(bytes) };
  const html = bytes.toString('utf8');
  return { titulo: tituloDoHtml(html, url), texto: /html/i.test(tipo) || /<html/i.test(html) ? htmlParaTexto(html) : html };
}

async function textoDoPdf(bytes) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return String(text || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

export async function handleConhecimentoArquivo(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;
  const tipo = String(req.body?.tipo || '');
  try {
    let titulo;
    let texto;
    const campos = {};
    if (tipo === 'link') {
      const url = String(req.body?.url || '').trim();
      ({ titulo, texto } = await lerLink(url));
      campos.url = url;
    } else if (tipo === 'pdf') {
      const base64 = String(req.body?.base64 || '');
      const bytes = Buffer.from(base64, 'base64');
      if (!bytes.length) throw Object.assign(new Error('Arquivo vazio.'), { status: 400 });
      if (bytes.length > MAX_PDF) throw Object.assign(new Error('PDF muito grande (limite de 3 MB).'), { status: 413 });
      titulo = String(req.body?.nome || 'Arquivo.pdf').slice(0, 150);
      texto = await textoDoPdf(bytes);
      campos.nomeArquivo = titulo;
    } else {
      res.status(400).json({ error: 'Tipo inválido.' });
      return;
    }

    if (!texto || texto.length < 20) {
      res.status(422).json({ error: 'Não encontrei texto nesse conteúdo (PDF escaneado como imagem não é lido).' });
      return;
    }
    campos.caracteres = texto.length;
    const r = await fetch(`${SUPABASE_URL}/rest/v1/robozinho_knowledge`, {
      method: 'POST',
      headers: supabaseHeaders({ Prefer: 'return=minimal' }),
      body: JSON.stringify({
        company_id: COMPANY_ID, tipo: 'arquivo', status: 'approved',
        titulo: String(titulo).slice(0, 150), conteudo: texto.slice(0, MAX_TEXTO), campos,
        created_by_name: 'Robozinho (arquivo/link)',
      }),
    });
    if (!r.ok) {
      console.error('[conhecimento-arquivo] falha ao salvar:', r.status, (await r.text().catch(() => '')).slice(0, 300));
      res.status(500).json({ error: 'Li o conteúdo, mas não consegui salvar.' });
      return;
    }
    res.status(200).json({ ok: true, caracteres: Math.min(texto.length, MAX_TEXTO) });
  } catch (err) {
    console.error('[conhecimento-arquivo] erro:', err?.message || err);
    const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    res.status(err?.status || (timeout ? 504 : 500)).json({ error: timeout ? 'O site demorou demais pra responder.' : (err?.status ? err.message : 'Não foi possível ler esse conteúdo.') });
  }
}
