// Recebe telefone + texto do front-end (ChatPanel) e manda a Evolution API disparar a
// mensagem de verdade pro WhatsApp do cliente. O front nunca fala direto com a Evolution
// API (evita expor a API Key no navegador) — sempre passa por aqui.
//
// POST /api/whatsapp-send
// body: { phone: "5593999999999", text: "Mensagem...", senderName?, leadId? }
// Foto/documento (o navegador sobe o arquivo direto pro Storage -- bucket whatsapp-media -- e manda so a URL
// pra ca; o arquivo NUNCA passa por esta funcao, porque a Vercel limita o corpo da requisicao a ~4,5 MB):
//   body: { phone, mediaUrl, mediaType: "image" | "document", fileName?, mimeType?, text? (legenda), senderName?, leadId? }
// Resposta: { ok, whatsappMessageId, createdAt, saved } -- `saved` = a mensagem ja foi registrada em
// crm_messages AQUI, depois da confirmacao da Evolution (o front nao precisa gravar de novo).

import { EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME, SUPABASE_URL, SUPABASE_ANON_KEY, COMPANY_ID, SEM_CRM_MESSAGES, APP_BASE_URL } from './_lib/whatsapp-config.js';
import { exigirUsuarioAutorizado } from './_lib/auth.js';
import { normalizarTelefoneBR } from './_lib/phone.js';
import { timestampParaIso } from './_lib/timestamp.js';
import { sinalizarMensagemNova } from './_lib/realtime-signal.js';
import { waitUntil } from '@vercel/functions';

// Postar status (1º lote) pode demorar até ~50 s.
export const config = { maxDuration: 60 };

// Depois que o WhatsApp CONFIRMA o envio: a conversa passa a ter essa mensagem como ultima
// (leads.last_message_at/direction/text), sobe pro topo da aba Mensagens e sai do estado de
// "aguardando resposta". NAO cria notificacao (notificacao e so de mensagem do cliente).
// Se o envio falhar, esta funcao nem e chamada -- last_message_at nao muda. Falha aqui nunca
// derruba a resposta: a mensagem ja foi enviada de verdade.
//  - `quando` = horario REAL da mensagem (messageTimestamp devolvido pela Evolution API; se nao vier,
//    o instante da confirmacao do envio) -- nunca o de processamento posterior.
//  - So avanca: se o lead ja tem uma ultima mensagem mais nova, nao volta no tempo.
async function resolverDestinoWhatsApp(numero, phone) {
  const informado = String(phone || '').trim();
  if (informado.includes('@g.us')) {
    return { remoteJid: informado, ehGrupo: true };
  }

  // Grupos são armazenados em whatsapp_groups com o JID real. O lead usa apenas
  // os dígitos do JID, então não podemos reconstruir com segurança grupos antigos
  // que tenham hífen no identificador; por isso consultamos a tabela e preservamos
  // exatamente o group_jid cadastrado.
  if (String(numero || '').replace(/\D/g, '').length >= 16) {
    try {
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/whatsapp_groups?company_id=eq.${COMPANY_ID}&select=group_jid&limit=500`,
        {
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          },
        }
      );
      if (r.ok) {
        const grupos = await r.json();
        const alvo = String(numero).replace(/\D/g, '');
        const grupo = Array.isArray(grupos)
          ? grupos.find(g => String(g?.group_jid || '').replace(/\D/g, '') === alvo)
          : null;
        if (grupo?.group_jid) return { remoteJid: grupo.group_jid, ehGrupo: true };
      }
    } catch (err) {
      console.warn('Não foi possível resolver o JID do grupo; seguindo como contato:', err);
    }
  }

  return { remoteJid: `${numero}@s.whatsapp.net`, ehGrupo: false };
}

async function atualizarLeadMensagemEnviada(telefones, text, quando) {
  const filtroMaisNova = encodeURIComponent(`(last_message_at.is.null,last_message_at.lt.${quando})`);
  await Promise.all(telefones.map(async (tel) => {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/leads?company_id=eq.${COMPANY_ID}&phone=eq.${encodeURIComponent(tel)}&or=${filtroMaisNova}`, {
        method: 'PATCH',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          last_message_at: quando,
          last_message_direction: 'outgoing',
          last_message_text: text,
          waiting_since: null,
          updated_at: new Date().toISOString(),
        }),
      });
      if (!r.ok) {
        const corpo = await r.text().catch(() => '');
        console.error('Falha ao atualizar a ultima mensagem do lead apos o envio (rodou add_last_message_at_to_leads.sql?):', r.status, corpo);
      }
    } catch (err) {
      console.error('Falha ao atualizar a ultima mensagem do lead apos o envio (nao impede o resto):', err);
    }
  }));
}

// Registra a mensagem enviada em crm_messages SO depois que a Evolution confirmou (envio falhou = nada e
// gravado e a conversa nao muda). Usa o horario real da mensagem e o id do WhatsApp; o "eco" que a
// Evolution manda no webhook (fromMe) e ignorado como duplicata pelo indice unico. Se o eco chegou ANTES
// deste insert (webhook grava como "Celular"), corrige remetente/lead na linha que ja existe.
// Devolve true quando a mensagem esta registrada em crm_messages.
async function registrarMensagemEnviada({ phone, text, senderName, leadId, whatsappMessageId, createdAt, media, quotedMessageId, quotedText, quotedSender, quotedMediaUrl, quotedMediaType }) {
  const headers = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' };
  try {
    const quoteVersions = (quotedMessageId || quotedText || quotedMediaUrl) ? [{
      quotedMessageId: quotedMessageId || null,
      quotedText: quotedText || null,
      quotedSender: quotedSender || null,
      quotedMediaUrl: quotedMediaUrl || null,
      quotedMediaType: quotedMediaType || null,
    }] : null;

    const postMsg = (comColunasDedicadas = true) => fetch(`${SUPABASE_URL}/rest/v1/crm_messages`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({
        company_id: COMPANY_ID,
        lead_id: leadId || null,
        phone,
        text,
        direction: 'outgoing',
        sender_name: senderName || null,
        channel: 'WhatsApp',
        whatsapp_message_id: whatsappMessageId || null,
        created_at: createdAt,
        ...(quoteVersions ? { versions: quoteVersions } : {}),
        ...(comColunasDedicadas && (quotedMessageId || quotedText) ? {
          quoted_message_id: quotedMessageId || null,
          quoted_text: quotedText || null,
          quoted_sender: quotedSender || null,
        } : {}),
        ...(media ? { content_type: media.tipo, media_url: media.url, file_name: media.fileName || null, media_mime_type: media.mimeType || null } : {}),
      }),
    });

    let r = await postMsg(true);
    if (!r.ok && (quotedMessageId || quotedText)) {
      r = await postMsg(false);
    }
    if (!r.ok) {
      console.error('Falha ao registrar mensagem enviada em crm_messages:', r.status, await r.text().catch(() => ''));
      return false;
    }
    if (whatsappMessageId && (senderName || leadId)) {
      // Correcao de remetente/lead: nao precisa segurar a resposta ao atendente (waitUntil mantem a
      // funcao viva ate terminar, sem atrasar o "enviado").
      waitUntil(fetch(`${SUPABASE_URL}/rest/v1/crm_messages?company_id=eq.${COMPANY_ID}&whatsapp_message_id=eq.${encodeURIComponent(whatsappMessageId)}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify({ ...(senderName ? { sender_name: senderName } : {}), ...(leadId ? { lead_id: leadId } : {}) }),
      }).catch(() => {}));
    }
    return true;
  } catch (err) {
    console.error('Falha ao registrar mensagem enviada em crm_messages:', err);
    return false;
  }
}

const FONTES_STATUS = { padrao: 1 };
async function postarStatus(st, res) {
  const tipo = ['text', 'image', 'video', 'audio'].includes(st.tipo) ? st.tipo : 'text';
  const texto = String(st.texto || '').slice(0, 700);
  const mediaUrl = typeof st.mediaUrl === 'string' ? st.mediaUrl : '';
  if (tipo === 'text' && !texto.trim()) { res.status(400).json({ error: 'Escreva o texto do status.' }); return; }
  if (tipo !== 'text' && !/^https?:\/\//.test(mediaUrl)) { res.status(400).json({ error: 'Faltou a imagem/vídeo do status.' }); return; }
  const corFundo = /^#[0-9a-f]{6}$/i.test(String(st.corFundo || '')) ? st.corFundo : '#128c7e';
  const corpo = {
    type: tipo,
    content: tipo === 'text' ? texto : mediaUrl,
    ...(tipo !== 'text' && texto ? { caption: texto } : {}),
    ...(tipo === 'text' ? { backgroundColor: corFundo, font: FONTES_STATUS.padrao } : {}),
  };
  // Para TODOS os contatos, em lotes (api/_lib/status-fila.js): o 1º lote agora, os outros um por minuto.
  try {
    const { postarStatusEmLotes } = await import('./_lib/status-fila.js');
    const r = await postarStatusEmLotes(corpo);
    if (r.primeiro === 'falhou') {
      // Nada de "publicado" falso: devolve o erro REAL da Evolution. A fila segue tentando os
      // lotes em segundo plano; se desistir, a postagem fica marcada e o admin recebe push.
      res.status(502).json({ error: `A Evolution recusou o status${r.erroPrimeiro ? `: ${r.erroPrimeiro}` : ''}. O sistema continua tentando em segundo plano; se desistir, você recebe um aviso.` });
      return;
    }
    res.status(200).json({ ok: true, total: r.total, lotes: r.lotes, ...(r.primeiro === 'inconfirmado' ? { aviso: 'O primeiro lote ficou sem confirmação da Evolution (tempo esgotado) — ele costuma ser entregue, mas não há confirmação.' } : {}) });
  } catch (err) {
    console.error('[whatsapp-send] status em lotes:', err?.message || err);
    res.status(502).json({ error: 'Não foi possível postar o status agora.' });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY) {
    res.status(500).json({ error: 'Evolution API não configurada — falta EVOLUTION_API_URL/EVOLUTION_API_KEY nas variáveis de ambiente da Vercel.' });
    return;
  }

  // So um usuario logado do CRM pode disparar mensagem usando a conta conectada —
  // sem essa checagem, qualquer pessoa que descobrisse essa URL conseguia mandar
  // mensagem em nome do numero conectado.
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  // Postar STATUS do WhatsApp (body.status = { tipo: 'text'|'image'|'video'|'audio', texto, mediaUrl, corFundo }).
  // Vai para todos os contatos (allContacts). Usa /message/sendStatus da Evolution v2.
  // Status agendado: body.statusAgenda = { acao: 'agendar'|'listar'|'alterar'|'cancelar', st?, quando?, id?, desde?, ate? }
  if (req.body?.statusAgenda && typeof req.body.statusAgenda === 'object') {
    const a = req.body.statusAgenda;
    try {
      const ag = await import('./_lib/status-agenda.js');
      if (a.acao === 'agendar') { res.status(200).json({ ok: true, item: await ag.agendarStatus(a.st, a.quando, req.headers['x-user-id']) }); return; }
      if (a.acao === 'listar') { res.status(200).json({ ok: true, itens: await ag.listarStatusAgendados(a.desde, a.ate) }); return; }
      if (a.acao === 'alterar') { res.status(200).json({ ok: true, item: await ag.alterarStatusAgendado(a.id, { quando: a.quando, st: a.st }) }); return; }
      if (a.acao === 'cancelar') { await ag.cancelarStatusAgendado(a.id); res.status(200).json({ ok: true }); return; }
      res.status(400).json({ ok: false, error: 'Ação desconhecida.' });
    } catch (err) {
      res.status(400).json({ ok: false, error: err?.message || 'Falha no agendamento.' });
    }
    return;
  }

  // Apagar MEU status (todas as cópias dos lotes de uma vez): body.apagarStatus = { ids: [...], postId? }
  if (req.body?.apagarStatus && Array.isArray(req.body.apagarStatus.ids)) {
    const ids = req.body.apagarStatus.ids.map(String).filter(Boolean).slice(0, 200);
    const { apagarMeusStatus } = await import('./_lib/status-captura.js');
    const apagados = await apagarMeusStatus(ids, req.body.apagarStatus.postId || null).catch(() => 0);
    res.status(200).json({ ok: apagados > 0, apagados, total: ids.length, error: apagados > 0 ? undefined : 'O WhatsApp não deixou apagar este status.' });
    return;
  }

  if (req.body?.status && typeof req.body.status === 'object') {
    await postarStatus(req.body.status, res);
    return;
  }

  const { phone, text, senderName, leadId, mediaUrl, mediaType, fileName, mimeType, quotedMessageId, quotedText, quotedSender, quotedMediaUrl, quotedMediaType } = req.body || {};
  const ehMidia = !!mediaUrl;
  if (!phone || (!ehMidia && !text)) {
    res.status(400).json({ error: 'Faltou telefone ou texto da mensagem.' });
    return;
  }
  if (ehMidia) {
    // Aceita arquivos do bucket whatsapp-media (enviados/ ou stickers/), storage do Supabase, URLs absolutas ou sticker válido
    const prefixoPermitido = `${SUPABASE_URL}/storage/v1/object/public/`;
    const ehStickerUrlValida = mediaType === 'sticker' && typeof mediaUrl === 'string' && (mediaUrl.startsWith(prefixoPermitido) || mediaUrl.startsWith('http') || mediaUrl.startsWith('data:image'));
    const ehMidiaPermitida = typeof mediaUrl === 'string' && (
      mediaUrl.startsWith(prefixoPermitido) ||
      mediaUrl.startsWith('http://') ||
      mediaUrl.startsWith('https://') ||
      mediaUrl.startsWith('data:image') ||
      mediaUrl.startsWith('/api/whatsapp-media')
    );
    if (!ehStickerUrlValida && !ehMidiaPermitida) {
      res.status(400).json({ error: 'Arquivo inválido: só é possível enviar arquivos enviados pelo próprio CRM.' });
      return;
    }
    if (mediaType !== 'image' && mediaType !== 'document' && mediaType !== 'sticker' && mediaType !== 'audio' && mediaType !== 'video') {
      res.status(400).json({ error: 'Tipo de arquivo não suportado: só foto (image), documento (document), figurinha (sticker), áudio ou vídeo.' });
      return;
    }
  }

  // So numeros, sem formatacao (espaco, parenteses, traco) — a Evolution API exige o
  // numero "cru", com codigo do pais na frente (ex: 55 93 99999-9999 -> 5593999999999).
  // Normaliza igual o webhook ja faz pro numero recebido: adiciona o "55" e o nono
  // digito quando estiverem faltando -- sem isso a Evolution recusa o envio dizendo
  // que o numero "nao existe" quando na verdade so falta o codigo do pais.
  const numero = normalizarTelefoneBR(phone.replace(/\D/g, ''));
  const { remoteJid, ehGrupo } = await resolverDestinoWhatsApp(numero, phone);

  // A Evolution API roda em outro servidor e busca a mídia sozinha a partir da URL —
  // não entende caminho relativo (ex: "/api/whatsapp-media?messageId=..."), que só faz
  // sentido pro navegador (que resolve contra o próprio domínio). Isso acontecia com
  // figurinhas salvas de uma conversa (favoritadas): a URL fica gravada como caminho
  // relativo e, ao reenviar, a Evolution recusava com "Owned media must be a url or
  // base64". Aqui garante que sempre vai uma URL absoluta pra Evolution API.
  const mediaUrlAbsoluta = (ehMidia && typeof mediaUrl === 'string' && mediaUrl.startsWith('/api/whatsapp-media') && APP_BASE_URL)
    ? `${APP_BASE_URL}${mediaUrl}`
    : mediaUrl;

  try {
    // Texto: sendText. Figurinha: sendSticker. Foto/documento: sendMedia (Evolution v2)
    const nomeArquivo = (typeof fileName === 'string' && fileName.trim()) ? fileName.trim().slice(0, 200) : undefined;
    const isQuotingImage = quotedMediaType === 'image' || !!quotedMediaUrl;
    const enviarPara = async (remoteJid) => {
    // Resposta a um STATUS (story): o WhatsApp quer a chave do status (status@broadcast + quem postou).
    const ehRespostaStatus = quotedSender === 'STATUS';
    const quotedPayload = quotedMessageId ? {
      key: {
        id: quotedMessageId,
        remoteJid: ehRespostaStatus ? 'status@broadcast' : remoteJid,
        fromMe: quotedSender === 'Você',
        ...(ehRespostaStatus ? { participant: remoteJid } : {}),
      },
      message: (ehRespostaStatus && quotedMediaType === 'video') ? {
        videoMessage: { caption: quotedText || '🎥 Vídeo', mimetype: 'video/mp4' },
      } : isQuotingImage ? {
        imageMessage: {
          caption: quotedText || '📷 Foto',
          mimetype: 'image/jpeg',
          ...(typeof quotedMediaUrl === 'string' && quotedMediaUrl.startsWith('http') ? { url: quotedMediaUrl } : {}),
        },
      } : {
        conversation: quotedText || text || '',
      },
    } : undefined;

    let r;
    if (mediaType === 'sticker') {
      r = await fetch(`${EVOLUTION_API_URL}/message/sendSticker/${INSTANCE_NAME}`, {
        method: 'POST',
        headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          number: remoteJid,
          sticker: mediaUrlAbsoluta,
        }),
      });
    } else if (mediaType === 'audio') {
      // Áudio vai como NOTA DE VOZ (igual gravação do WhatsApp): sendWhatsAppAudio com encoding:true faz a
      // Evolution converter para OGG/Opus PTT. Pelo sendMedia ele chegava como arquivo de áudio.
      r = await fetch(`${EVOLUTION_API_URL}/message/sendWhatsAppAudio/${INSTANCE_NAME}`, {
        method: 'POST',
        headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          number: remoteJid,
          audio: mediaUrlAbsoluta,
          encoding: true,
          ...(quotedPayload ? { quoted: quotedPayload } : {}),
        }),
      });
    } else if (ehMidia) {
      r = await fetch(`${EVOLUTION_API_URL}/message/sendMedia/${INSTANCE_NAME}`, {
        method: 'POST',
        headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          number: remoteJid,
          mediatype: mediaType,
          mimetype: (typeof mimeType === 'string' && mimeType) ? mimeType : (mediaType === 'image' ? 'image/jpeg' : 'application/octet-stream'),
          caption: text || '',
          media: mediaUrlAbsoluta,
          fileName: nomeArquivo || (mediaType === 'image' ? 'foto.jpg' : 'documento'),
          ...(quotedPayload ? { quoted: quotedPayload } : {}),
        }),
      });
    } else {
      r = await fetch(`${EVOLUTION_API_URL}/message/sendText/${INSTANCE_NAME}`, {
        method: 'POST',
        headers: { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          number: remoteJid,
          text,
          ...(quotedPayload ? { quoted: quotedPayload } : {}),
        }),
      });
    }

    return r;
    };

    let r = await enviarPara(remoteJid);

    // Alguns celulares antigos do Brasil estao registrados no WhatsApp SEM o nono digito.
    // O CRM normaliza tudo para 55DDD9XXXXXXXX, e a Evolution responde exists:false para esses.
    // Nesse caso (e so nesse) tenta de novo com o JID sem o 9.
    if (!r.ok && !ehGrupo) {
      const corpoTentativa = await r.text();
      const cel = /^55(\d{2})9([6-9]\d{7})$/.exec(numero);
      if (cel && /"exists"\s*:\s*false/.test(corpoTentativa)) {
        const jidSem9 = `55${cel[1]}${cel[2]}@s.whatsapp.net`;
        console.warn('Numero sem WhatsApp com o 9; tentando sem o nono digito:', jidSem9);
        r = await enviarPara(jidSem9);
        if (!r.ok) {
          const corpo2 = await r.text();
          console.error('Evolution API recusou o envio (tentativa sem o 9):', corpo2);
          res.status(502).json({
            error: 'A Evolution API recusou o envio dessa mensagem.',
            evolutionStatus: r.status,
            detalhe: corpo2.slice(0, 500),
          });
          return;
        }
      } else {
        console.error('Evolution API recusou o envio:', corpoTentativa);
        res.status(502).json({
          error: 'A Evolution API recusou o envio dessa mensagem.',
          evolutionStatus: r.status,
          detalhe: corpoTentativa.slice(0, 500),
        });
        return;
      }
    } else if (!r.ok) {
      const errBody = await r.text();
      console.error('Evolution API recusou o envio:', errBody);
      res.status(502).json({
        error: 'A Evolution API recusou o envio dessa mensagem.',
        evolutionStatus: r.status,
        detalhe: errBody.slice(0, 500),
      });
      return;
    }

    // Pega o id da mensagem que a propria Evolution API devolveu no envio -- o front-end
    // salva esse id junto com a mensagem no crm_messages. Isso e o que permite ao webhook
    // (que recebe o "eco" de toda mensagem enviada, inclusive essa) reconhecer que essa
    // mensagem especifica ja foi gravada por aqui e nao duplicar quando o evento
    // messages.upsert com fromMe:true chegar (ver whatsapp-webhook.js).
    let idMensagem = null;
    let horarioMensagem;
    try {
      const corpo = await r.json();
      idMensagem = corpo?.key?.id || corpo?.message?.key?.id || null;
      horarioMensagem = timestampParaIso(corpo?.messageTimestamp ?? corpo?.message?.messageTimestamp);
    } catch (err) {
      // Corpo nao veio em JSON valido -- segue sem o id (webhook so nao vai conseguir
      // deduplicar essa mensagem em particular, sem prejuizo pro envio em si)
    }

    // Envio confirmado pela Evolution API. O lead pode estar salvo com o telefone como o front
    // mandou (`phone`) ou normalizado (`numero`) -- atualiza os dois, sem repetir se forem iguais.
    // Com await: no serverless, o que ficar pendente depois da resposta pode ser cortado.
    const quandoEnviada = horarioMensagem || new Date().toISOString();
    // Sem legenda, a mensagem de midia mostra um rotulo no lugar do texto (mesma ideia do "🎵 Áudio").
    const textoDaMensagem = text || (ehMidia ? (mediaType === 'image' ? '📷 Foto' : mediaType === 'sticker' ? '🌟 Figurinha' : (nomeArquivo || 'Documento')) : text);
    const midia = ehMidia ? { tipo: mediaType, url: mediaUrl, fileName: nomeArquivo, mimeType } : null;
    // Os dois gravam em tabelas diferentes e nao dependem um do outro: rodam juntos (antes, em fila).
    const [salva] = await Promise.all([
      SEM_CRM_MESSAGES ? Promise.resolve(true) : registrarMensagemEnviada({
        phone: numero || phone, text: textoDaMensagem, senderName, leadId, whatsappMessageId: idMensagem, createdAt: quandoEnviada, media: midia,
        quotedMessageId, quotedText, quotedSender, quotedMediaUrl, quotedMediaType,
      }),
      atualizarLeadMensagemEnviada(Array.from(new Set([phone, numero])), textoDaMensagem, quandoEnviada),
    ]);

    res.status(200).json({ ok: true, whatsappMessageId: idMensagem, createdAt: quandoEnviada, saved: salva });
    // FASE 3 passo 3: avisa quem estiver com essa conversa aberta pra rebuscar na Evolution API
    // (sinal leve, sem conteudo) -- so depois da resposta, nunca atrasa o envio em si.
    if (salva) waitUntil(sinalizarMensagemNova(numero || phone));
  } catch (err) {
    console.error('Erro ao enviar mensagem via Evolution API:', err);
    res.status(500).json({ error: 'Não foi possível enviar a mensagem. Confira se a Evolution API está no ar e o número está conectado.' });
  }
}
