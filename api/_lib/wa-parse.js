// Funções de parsing do payload de mensagem da Evolution API/Baileys, compartilhadas entre
// api/whatsapp-webhook.js (mensagem chegando em tempo real) e api/whatsapp-messages.js
// (histórico buscado ao vivo, Fase 3). Extraído do webhook pra não duplicar essa lógica —
// o comportamento é exatamente o mesmo de antes, só mudou de arquivo.

// Percorre o objeto `message` da Evolution/Baileys e devolve o "node" de midia bruto
// (imageMessage/videoMessage/documentMessage/audioMessage/stickerMessage), sem desembrulhar
// texto -- usado pra extrairInfoMidia conseguir o mimetype/fileName/caption reais.
export function encontrarNodeMidia(message, profundidade = 0) {
  if (!message || profundidade > 4) return null;
  if (message.imageMessage) return { tipo: 'image', node: message.imageMessage };
  if (message.videoMessage) return { tipo: 'video', node: message.videoMessage };
  if (message.documentMessage) return { tipo: 'document', node: message.documentMessage };
  if (message.documentWithCaptionMessage?.message?.documentMessage) {
    return { tipo: 'document', node: message.documentWithCaptionMessage.message.documentMessage };
  }
  if (message.audioMessage) return { tipo: 'audio', node: message.audioMessage };
  if (message.stickerMessage) return { tipo: 'sticker', node: message.stickerMessage };
  if (message.ptvMessage) return { tipo: 'video', node: message.ptvMessage };

  const embrulho =
    message.deviceSentMessage?.message ||
    message.ephemeralMessage?.message ||
    message.viewOnceMessage?.message ||
    message.viewOnceMessageV2?.message ||
    message.viewOnceMessageV2Extension?.message;
  if (embrulho) return encontrarNodeMidia(embrulho, profundidade + 1);

  return null;
}

// Extensao a partir do mimetype -- usada quando a midia nao tem fileName proprio
// (imagem/video/audio/figurinha, que so o documentMessage costuma trazer).
export function extensaoPorMimetype(mimetype) {
  if (!mimetype) return '';
  const base = mimetype.split(';')[0].trim();
  const mapa = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov',
    'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav',
    'application/pdf': 'pdf',
  };
  return mapa[base] || (base.includes('/') ? base.split('/')[1] : '');
}

// Percorre o objeto `message` da Evolution/Baileys e devolve um texto exibivel pro chat.
// Mensagens efemeras ("apagar apos ler") e "ver uma vez" vem embrulhadas em mais um nivel
// (ephemeralMessage.message / viewOnceMessage(V2).message) — sem desembrulhar isso, o
// texto real nunca e encontrado e a mensagem eh descartada em silencio.
export function extrairTextoMensagem(message, profundidade = 0) {
  if (!message || profundidade > 4) return '';

  if (typeof message.conversation === 'string') return message.conversation;
  if (message.extendedTextMessage?.text) return message.extendedTextMessage.text;

  // Midia com legenda — se nao tiver legenda, mostra um rotulo pra mensagem nao sumir do chat
  if (message.imageMessage) return message.imageMessage.caption || '📷 Imagem';
  if (message.videoMessage) return message.videoMessage.caption || '🎥 Vídeo';
  if (message.documentMessage || message.documentWithCaptionMessage) {
    const doc = message.documentMessage || message.documentWithCaptionMessage?.message?.documentMessage;
    return doc?.caption || (doc?.fileName ? `📄 ${doc.fileName}` : '📄 Documento');
  }
  if (message.audioMessage) return message.audioMessage.ptt ? '🎤 Áudio' : '🎵 Áudio';
  if (message.stickerMessage || message.lottieStickerMessage) return '🌟 Figurinha';
  if (message.ptvMessage) return '🎥 Vídeo';
  if (message.locationMessage || message.liveLocationMessage) return textoLocalizacao(message.locationMessage || message.liveLocationMessage, !!message.liveLocationMessage);
  if (message.contactMessage) return textoContato(message.contactMessage);
  if (message.contactsArrayMessage) {
    const lista = (message.contactsArrayMessage.contacts || []).map(textoContato).filter(Boolean);
    return lista.length ? lista.join('\n\n') : '📇 Contatos';
  }
  const enquete = message.pollCreationMessage || message.pollCreationMessageV2 || message.pollCreationMessageV3;
  if (enquete) {
    const opcoes = (enquete.options || []).map(o => `• ${o.optionName || ''}`).join('\n');
    return `📊 Enquete: ${enquete.name || ''}${opcoes ? `\n${opcoes}` : ''}`;
  }
  if (message.eventMessage) return `📅 Evento: ${message.eventMessage.name || ''}`.trim();
  if (message.buttonsResponseMessage) return message.buttonsResponseMessage.selectedDisplayText || '';
  if (message.listResponseMessage) return message.listResponseMessage.title || message.listResponseMessage.singleSelectReply?.selectedRowId || '';
  if (message.templateButtonReplyMessage) return message.templateButtonReplyMessage.selectedDisplayText || '';

  // "Ver uma vez": o WhatsApp não entrega o conteúdo para aparelhos conectados (CRM/WhatsApp Web).
  // Mostra um aviso no lugar, para a mensagem não sumir do chat.
  const viewOnce = message.viewOnceMessage?.message || message.viewOnceMessageV2?.message || message.viewOnceMessageV2Extension?.message;
  if (viewOnce) {
    const tipo = viewOnce.imageMessage ? 'Foto' : viewOnce.videoMessage ? 'Vídeo' : viewOnce.audioMessage ? 'Áudio' : 'Mensagem';
    return `👁️ ${tipo} de visualização única (se não abrir aqui, veja no WhatsApp do celular)`;
  }
  if (message.imageMessage?.viewOnce || message.videoMessage?.viewOnce || message.audioMessage?.viewOnce) {
    return '👁️ Mensagem de visualização única — abra no WhatsApp do celular para ver.';
  }
  // Mensagem enviada por outro aparelho do mesmo número (deviceSentMessage) / efêmera: conteúdo um nível mais fundo
  const embrulho =
    message.deviceSentMessage?.message ||
    message.ephemeralMessage?.message ||
    message.viewOnceMessage?.message ||
    message.viewOnceMessageV2?.message ||
    message.viewOnceMessageV2Extension?.message ||
    message.documentWithCaptionMessage?.message;
  if (embrulho) return extrairTextoMensagem(embrulho, profundidade + 1);

  return '';
}

// Monta { mediaUrl, fileName, contentType } a partir de um registro de mensagem (msg.message +
// msg.key.id), sem baixar nada -- mediaUrl aponta pra api/whatsapp-media.js, que busca ao vivo
// na Evolution API só quando alguém realmente abrir a mídia. Usado tanto pelo webhook (mensagem
// chegando agora) quanto pelo endpoint de histórico (Fase 3).
export function extrairInfoMidia(msg, appBaseUrl) {
  const midia = encontrarNodeMidia(msg?.message);
  if (!midia) return null;

  const messageId = msg?.key?.id;
  if (!messageId) return null;

  const mimetype = midia.node?.mimetype || 'application/octet-stream';
  const extensao = extensaoPorMimetype(mimetype) || 'bin';
  const fileName = midia.node?.fileName || `${midia.tipo}-${messageId}.${extensao}`;
  // URL RELATIVA de propósito: o navegador resolve no mesmo domínio em que o CRM está aberto. Antes usava
  // APP_BASE_URL/VERCEL_URL (endereço de UM deploy específico, que a Vercel pode proteger com login) e, sem
  // essas variáveis, a mídia nem era registrada. `appBaseUrl` fica só por compatibilidade e é ignorado.
  const mediaUrl = `/api/whatsapp-media?messageId=${encodeURIComponent(messageId)}`;
  return { mediaUrl, fileName, contentType: midia.tipo };
}

// Extrai informações de citação / resposta (quando o cliente ou atendente marca uma mensagem anterior no WhatsApp).
// Baileys / Evolution API coloca isso em `contextInfo`:
//  - stanzaId: id da mensagem original citada
//  - participant: remetente da mensagem citada (número@s.whatsapp.net)
//  - quotedMessage: conteúdo original da mensagem citada
export function extrairContextoCitacao(message, profundidade = 0) {
  if (!message || profundidade > 4) return null;

  const ctx =
    message.extendedTextMessage?.contextInfo ||
    message.imageMessage?.contextInfo ||
    message.videoMessage?.contextInfo ||
    message.documentMessage?.contextInfo ||
    message.documentWithCaptionMessage?.message?.documentMessage?.contextInfo ||
    message.audioMessage?.contextInfo ||
    message.stickerMessage?.contextInfo ||
    message.buttonsResponseMessage?.contextInfo ||
    message.listResponseMessage?.contextInfo ||
    message.templateButtonReplyMessage?.contextInfo;

  const citacaoDireta = citacaoDeContexto(ctx);
  if (citacaoDireta) return citacaoDireta;

  // Se estiver embrulhado em mensagem efêmera ou viewOnce
  const embrulho =
    message.ephemeralMessage?.message ||
    message.viewOnceMessage?.message ||
    message.viewOnceMessageV2?.message ||
    message.viewOnceMessageV2Extension?.message ||
    message.documentWithCaptionMessage?.message;
  if (embrulho) return extrairContextoCitacao(embrulho, profundidade + 1);

  // Último recurso: procura um `contextInfo` com citação em QUALQUER ponto da mensagem. Respostas de
  // TEXTO do cliente chegavam sem citação (só mídia funcionava) porque a Evolution nem sempre põe o
  // contextInfo nos campos fixos acima. Só roda na raiz (profundidade 0) e com limite de profundidade.
  if (profundidade === 0) return buscarContextoCitacao(message, 0);

  return null;
}

// Converte um contextInfo ({ stanzaId, participant, quotedMessage }) no formato de citação do CRM.
// Devolve null se o contextInfo não tem citação (stanzaId/quotedMessage).
export function citacaoDeContexto(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  if (!(ctx.quotedMessage || ctx.stanzaId)) return null;
  const quotedText = ctx.quotedMessage ? extrairTextoMensagem(ctx.quotedMessage) : '';
  const quotedMessageId = ctx.stanzaId || null;
  const participantRaw = String(ctx.participant || '').replace(/@.*$/, '').replace(/\D/g, '');
  const midiaCitada = ctx.quotedMessage ? encontrarNodeMidia(ctx.quotedMessage) : null;
  // Resposta a um STATUS (o cliente respondeu o seu status, ou você respondeu o dele): o contextInfo
  // aponta para status@broadcast. quotedSender 'STATUS' faz o chat mostrar "Respondeu ao status".
  const ehStatus = String(ctx.remoteJid || '') === 'status@broadcast';
  return {
    quotedMessageId,
    quotedText: quotedText || (midiaCitada?.tipo === 'image' ? '📷 Foto' : midiaCitada?.tipo === 'video' ? '🎥 Vídeo' : (ehStatus ? 'Status' : null)),
    quotedSender: ehStatus ? 'STATUS' : (participantRaw || null),
    quotedMediaType: midiaCitada?.tipo || null,
  };
}

// Varre o objeto atrás de uma chave `contextInfo` que traga citação. Limite de profundidade pra nunca
// travar em payload grande; ignora textos/números e a chave da própria mensagem citada.
function buscarContextoCitacao(no, profundidade) {
  if (!no || typeof no !== 'object' || profundidade > 6) return null;
  if (no.contextInfo) {
    const c = citacaoDeContexto(no.contextInfo);
    if (c) return c;
  }
  for (const chave of Object.keys(no)) {
    if (chave === 'quotedMessage' || chave === 'contextInfo') continue;
    const filho = no[chave];
    if (filho && typeof filho === 'object') {
      const achou = buscarContextoCitacao(filho, profundidade + 1);
      if (achou) return achou;
    }
  }
  return null;
}


// Localização: nome/endereço (se tiver) + link do Google Maps que abre no celular e no computador.
export function textoLocalizacao(loc, aoVivo = false) {
  if (!loc) return '📍 Localização';
  const lat = Number(loc.degreesLatitude), lng = Number(loc.degreesLongitude);
  const titulo = aoVivo ? '📍 Localização em tempo real' : '📍 Localização';
  const nome = [loc.name, loc.address].filter(Boolean).join(' — ');
  const link = Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)
    ? `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}` : (loc.url || '');
  return [nome ? `${titulo}: ${nome}` : titulo, link].filter(Boolean).join('\n');
}

// Contato compartilhado: nome + telefone(s) lidos do vCard.
export function textoContato(c) {
  if (!c) return '';
  const vcard = String(c.vcard || '');
  const nomeVcard = (/^FN[^:]*:(.*)$/mi.exec(vcard)?.[1] || '').trim();
  const nome = (c.displayName || nomeVcard || 'Contato').trim();
  const fones = [];
  for (const linha of vcard.split(/\r?\n/)) {
    if (!/^(item\d+\.)?TEL/i.test(linha)) continue;
    const waid = /waid=(\d+)/i.exec(linha)?.[1];
    const valor = linha.split(':').slice(1).join(':').trim();
    const fone = valor || (waid ? `+${waid}` : '');
    if (fone && !fones.includes(fone)) fones.push(fone);
  }
  return [`📇 Contato: ${nome}`, ...fones.map(f => `📞 ${f}`)].join('\n');
}

// Tipos que NÃO são conteúdo para o chat (controle do WhatsApp). Mensagem só com eles é ignorada.
const TIPOS_DE_CONTROLE = new Set([
  'messageContextInfo', 'senderKeyDistributionMessage', 'protocolMessage', 'reactionMessage', 'encReactionMessage',
  'pollUpdateMessage', 'keepInChatMessage', 'pinInChatMessage', 'editedMessage', 'messageHistoryBundle',
  'botInvokeMessage', 'albumMessage', 'encCommentMessage', 'peerDataOperationRequestMessage', 'peerDataOperationRequestResponseMessage',
]);

// Mensagem que chegou mas o CRM não consegue mostrar (sem texto reconhecível): devolve um aviso para
// ela aparecer no chat em vez de sumir. null = não é mensagem para o chat (controle, aviso de grupo...).
export function avisoMensagemNaoSuportada(msg) {
  const m = msg?.message;
  const stub = msg?.messageStubType;
  // CIPHERTEXT (2): o WhatsApp não liberou o conteúdo para este aparelho (comum em "ver uma vez").
  if ((!m || !Object.keys(m).length) && (stub === 2 || stub === 'CIPHERTEXT')) {
    return '⚠️ Esta mensagem não pode ser exibida aqui. Abra no WhatsApp do celular para ver.';
  }
  if (!m) return null;
  const tipos = Object.keys(m).filter(k => !TIPOS_DE_CONTROLE.has(k));
  if (!tipos.length) return null;
  return '⚠️ Mensagem que o CRM não consegue mostrar (tipo não suportado). Abra no WhatsApp do celular para ver.';
}
