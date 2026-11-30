// Download do áudio de uma mensagem (Evolution API ao vivo ou bucket antigo do CRM) e o erro padrão
// da transcrição. Usado por api/_lib/groq-transcricao.js e api/_lib/transcricao-audio.js.
// (Antes ficava em gemini-transcricao.js, removido quando o CRM deixou de usar o Gemini.)
import { SUPABASE_URL } from './whatsapp-config.js';
import { buscarMidiaEvolution, messageIdDaMediaUrl, ErroMidia } from './evolution-media.js';

// Só aceita áudio que já está no bucket de mídia do próprio CRM (evita usar a função
// como proxy pra baixar qualquer URL da internet).
export const PREFIXO_PERMITIDO = `${SUPABASE_URL}/storage/v1/object/public/whatsapp-media/`;

// `temporario` = vale tentar de novo depois (cota, instabilidade do provedor, falha de rede).
export class ErroTranscricao extends Error {
  constructor(status, message, temporario = false) {
    super(message);
    this.status = status;
    this.temporario = temporario;
  }
}

// Baixa o áudio a partir da URL gravada na mensagem e devolve os bytes + o content-type informado.
// Fica separado do provedor de transcrição, pra a regra de "de onde pode vir
// o áudio" ficar num lugar só. Erros de URL ausente/inválida, mídia indisponível, falha ao baixar e
// arquivo vazio saem como ErroTranscricao (o limite de tamanho é de cada provedor).
export async function baixarAudioDaUrl(mediaUrl) {
  // Áudio atual: a URL é /api/whatsapp-media?messageId=... (em qualquer host, ou relativa). Em vez de baixar essa
  // URL do próprio site (que muda a cada deploy e pode estar protegida pela Vercel), busca direto na Evolution.
  // Áudio antigo (bucket whatsapp-media do Supabase): continua baixando da URL do bucket.
  if (!mediaUrl) {
    throw new ErroTranscricao(400, 'Este áudio não tem arquivo (URL) associado.');
  }
  const messageId = messageIdDaMediaUrl(mediaUrl);
  const doBucketAntigo = typeof mediaUrl === 'string' && mediaUrl.startsWith(PREFIXO_PERMITIDO);
  if (!messageId && !doBucketAntigo) {
    throw new ErroTranscricao(400, 'URL do áudio inválida.');
  }

  let buffer;
  let contentType;
  if (messageId) {
    try {
      const midia = await buscarMidiaEvolution(messageId);
      buffer = midia.bytes;
      contentType = midia.mimetype;
    } catch (err) {
      if (err instanceof ErroMidia) {
        // 404 (mídia expirou no WhatsApp) não adianta tentar de novo; o resto pode ser passageiro.
        throw new ErroTranscricao(err.status === 404 ? 404 : 502, err.status === 404 ? err.message : 'Não foi possível baixar o áudio.', err.status !== 404);
      }
      throw new ErroTranscricao(502, 'Não foi possível baixar o áudio.', true);
    }
  } else {
    let arquivo;
    try {
      arquivo = await fetch(mediaUrl);
    } catch {
      throw new ErroTranscricao(502, 'Não foi possível baixar o áudio.', true);
    }
    if (!arquivo.ok) throw new ErroTranscricao(502, 'Não foi possível baixar o áudio.', true);
    buffer = Buffer.from(await arquivo.arrayBuffer());
    contentType = arquivo.headers.get('content-type');
  }
  if (buffer.length === 0) throw new ErroTranscricao(422, 'O arquivo de áudio está vazio.');
  return { buffer, contentType, urlParaMime: messageId ? '' : mediaUrl };
}
