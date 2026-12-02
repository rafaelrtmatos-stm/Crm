// MÍDIA PARA O AGENTE DE IA — só roda quando o Agente está atendendo a conversa (chamado de
// responderComoAgente, depois de todas as checagens). Nada disso acontece com a IA desligada.
//
//   🎤 Áudio  → transcreve (Groq Whisper) e grava a transcrição na fila (aparece no CRM embaixo do áudio);
//              a IA responde ao que o cliente FALOU. Falhou: pede com carinho para escrever.
//   📷 Foto   → um modelo de visão descreve a imagem em 1–2 frases; a IA responde sabendo o que é.
//   🎥 Vídeo  → a IA não assiste: agradece, diz que recebeu o vídeo e que a equipe já vai atender
//              (e passa para a equipe).
// Só as mensagens do cliente DEPOIS da última resposta da loja (as que a IA vai responder), no máximo 3.

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { enfileirarTranscricao, processarTranscricao } from './transcricao-fila.js';
import { baixarAudioDaUrl } from './audio-download.js';

const MODELO_VISAO = process.env.GROQ_MODELO_VISAO || 'meta-llama/llama-4-scout-17b-16e-instruct';
const MAX_IMAGEM_BYTES = 3.5 * 1024 * 1024; // a Groq aceita imagem em base64 até ~4 MB

export const TEXTO_VIDEO = '[🎥 O cliente mandou um VÍDEO. Você não consegue assistir vídeos: agradeça com carinho, diga que recebeu o vídeo e que a equipe já vai olhar e atender. Marque "encaminhar_humano": true.]';
export const TEXTO_AUDIO_FALHOU = '[🎤 O cliente mandou um áudio que não deu para ouvir. Peça com carinho para ele escrever, ou diga que a equipe já vai ouvir e responder.]';
export const TEXTO_FOTO_FALHOU = '[📷 O cliente mandou uma foto que você não conseguiu ver. Agradeça e pergunte com carinho do que se trata (ou diga que a equipe vai olhar).]';

async function rest(caminho) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { headers: supabaseHeaders(), signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  return r.json().catch(() => null);
}

async function transcricaoPronta(whatsappMessageId) {
  const l = await rest(`wa_transcricao_fila?whatsapp_message_id=eq.${encodeURIComponent(whatsappMessageId)}&select=transcription,transcription_status&limit=1`);
  const t = l?.[0]?.transcription?.text;
  return t ? String(t).trim() : null;
}

async function ouvirAudio(m) {
  if (!m.whatsapp_message_id || !m.media_url) return null;
  const ja = await transcricaoPronta(m.whatsapp_message_id).catch(() => null);
  if (ja) return ja;
  await enfileirarTranscricao({ phone: m.phone, whatsappMessageId: m.whatsapp_message_id, mediaUrl: m.media_url, contentType: 'audio' }).catch(() => null);
  await processarTranscricao({ whatsappMessageId: m.whatsapp_message_id }).catch(() => null);
  return transcricaoPronta(m.whatsapp_message_id).catch(() => null);
}

export async function descreverImagem(mediaUrl, legenda = '', fetchFn = fetch) {
  const chave = process.env.GROQ_API_KEY;
  if (!chave || !mediaUrl) return null;
  const { buffer, contentType } = await baixarAudioDaUrl(mediaUrl); // baixa qualquer mídia da mensagem (Evolution)
  if (!buffer?.length || buffer.length > MAX_IMAGEM_BYTES) return null;
  const tipo = /^image\//.test(String(contentType || '')) ? contentType.split(';')[0] : 'image/jpeg';
  const r = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      model: MODELO_VISAO,
      temperature: 0.2,
      max_tokens: 200,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: `Um cliente de uma gráfica/comunicação visual (adesivos, banners, fachadas, envelopamento de moto e carro, cartões) mandou esta foto pelo WhatsApp${legenda ? ` com a legenda "${legenda}"` : ''}. Descreva em português, em no máximo 2 frases curtas, o que aparece e o que pode ser útil para o atendimento (objeto, modelo, cores, textos visíveis, medidas se houver). Não invente.` },
          { type: 'image_url', image_url: { url: `data:${tipo};base64,${buffer.toString('base64')}` } },
        ],
      }],
    }),
  });
  if (!r.ok) { console.warn('[midia-ia] visão HTTP', r.status, (await r.text().catch(() => '')).slice(0, 200)); return null; }
  const d = await r.json().catch(() => null);
  const t = d?.choices?.[0]?.message?.content;
  return t ? String(t).trim().slice(0, 500) : null;
}

/**
 * Lê as mensagens do cliente que a IA vai responder e devolve um mapa id da mensagem → texto para a IA.
 * @param {Array<{id, direction, text, content_type, media_url, whatsapp_message_id, phone}>} linhas da mais antiga para a mais nova
 */
export async function entenderMidias(linhas) {
  const mapa = new Map();
  const pendentes = [];
  for (let i = linhas.length - 1; i >= 0; i--) {
    const m = linhas[i];
    if (m.direction !== 'incoming') break; // só o que veio depois da última resposta da loja
    if (['audio', 'image', 'video'].includes(m.content_type)) pendentes.push(m);
  }
  await Promise.all(pendentes.slice(0, 3).map(async (m) => {
    const legenda = /^(🎤|🎵|📷|🎥)/.test(String(m.text || '')) ? '' : String(m.text || '').trim();
    try {
      if (m.content_type === 'video') {
        mapa.set(m.id, legenda ? `${TEXTO_VIDEO} (Legenda do vídeo: "${legenda}")` : TEXTO_VIDEO);
      } else if (m.content_type === 'audio') {
        const t = await ouvirAudio(m);
        mapa.set(m.id, t ? `🎤 (áudio do cliente, transcrito): "${t}"` : TEXTO_AUDIO_FALHOU);
      } else {
        const d = await descreverImagem(m.media_url, legenda);
        mapa.set(m.id, d ? `📷 (foto do cliente${legenda ? `, legenda: "${legenda}"` : ''}) — na foto: ${d}` : (legenda ? `📷 Foto com a legenda: "${legenda}"` : TEXTO_FOTO_FALHOU));
      }
    } catch (err) {
      console.warn('[midia-ia] não deu para entender a mídia:', err?.message || err);
      mapa.set(m.id, m.content_type === 'audio' ? TEXTO_AUDIO_FALHOU : m.content_type === 'video' ? TEXTO_VIDEO : TEXTO_FOTO_FALHOU);
    }
  }));
  return mapa;
}
