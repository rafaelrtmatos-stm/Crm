// Endpoint combinado das ações sobre uma mensagem MINHA (editar/apagar), igual ao
// "Editar"/"Apagar para todos" do WhatsApp — agrupa em UMA Serverless Function os dois
// endpoints que antes eram arquivos separados (whatsapp-edit-message.js e
// whatsapp-delete-message.js), só pra respeitar o limite de 12 Serverless Functions do plano
// Hobby da Vercel.
//
// As URLs públicas continuam EXATAMENTE as mesmas de antes — o roteamento é feito no
// vercel.json, que reescreve cada URL original pra cá com um parâmetro `rota` interno
// (o front-end não muda nada). Autenticação, variáveis de ambiente, comportamento e
// respostas de cada rota são idênticos aos arquivos originais — só o arquivo físico mudou.
//
// POST /api/whatsapp-edit-message   (chega aqui como ?rota=editar)
//   body: { messageId: "<uuid da linha em crm_messages>", novoTexto: "...", senderName? }
//   -> edita o texto no WhatsApp (Evolution API) e guarda o histórico em crm_messages.versions
//
// POST /api/whatsapp-delete-message (chega aqui como ?rota=apagar)
//   body: { messageId: "<uuid da linha em crm_messages>", senderName? }
//   -> apaga a mensagem pra todos no WhatsApp (Evolution API) e marca deleted_at/deleted_by
//      em crm_messages (nunca apaga a linha -- o texto original fica preservado no banco)

import { EVOLUTION_API_URL, INSTANCE_NAME, SUPABASE_URL, COMPANY_ID, evolutionHeaders, supabaseHeaders } from './_lib/whatsapp-config.js';
import { exigirUsuarioAutorizado } from './_lib/auth.js';
import { normalizarTelefoneBR } from './_lib/phone.js';

// --- rota=editar (ex api/whatsapp-edit-message.js) ---
async function handleEditar(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const { messageId, novoTexto, senderName } = req.body || {};
  const textoNovo = (typeof novoTexto === 'string' ? novoTexto : '').trim();
  if (!messageId || !textoNovo) {
    res.status(400).json({ error: 'Faltou o id da mensagem ou o novo texto.' });
    return;
  }

  try {
    const buscaResp = await fetch(
      `${SUPABASE_URL}/rest/v1/crm_messages?id=eq.${encodeURIComponent(messageId)}&company_id=eq.${COMPANY_ID}&select=id,phone,text,direction,whatsapp_message_id,deleted_at,versions,current_version_index,group_jid`,
      { headers: supabaseHeaders() }
    );
    const linhas = await buscaResp.json().catch(() => []);
    const msg = Array.isArray(linhas) ? linhas[0] : null;
    if (!msg) {
      res.status(404).json({ error: 'Mensagem não encontrada.' });
      return;
    }
    if (msg.direction !== 'outgoing') {
      res.status(403).json({ error: 'Só é possível editar mensagens enviadas por você.' });
      return;
    }
    if (msg.deleted_at) {
      res.status(400).json({ error: 'Essa mensagem foi apagada e não pode ser editada.' });
      return;
    }
    if (!msg.whatsapp_message_id) {
      res.status(400).json({ error: 'Essa mensagem não tem id do WhatsApp (mensagem antiga demais) e não pode ser editada.' });
      return;
    }
    if (textoNovo === (msg.text || '')) {
      res.status(200).json({ ok: true, semMudanca: true });
      return;
    }

    // Grupo: a mensagem vive no JID do grupo (antes ia para o telefone e a Evolution recusava)
    const grupoJid = msg.group_jid ? (String(msg.group_jid).includes('@') ? String(msg.group_jid) : `${msg.group_jid}@g.us`) : null;
    const remoteJid = grupoJid || `${msg.phone.replace(/\D/g, '')}@s.whatsapp.net`;
    const numero = grupoJid || normalizarTelefoneBR(msg.phone.replace(/\D/g, ''));
    const evoResp = await fetch(`${EVOLUTION_API_URL}/chat/updateMessage/${INSTANCE_NAME}`, {
      method: 'POST',
      headers: evolutionHeaders(),
      body: JSON.stringify({
        number: numero,
        text: textoNovo,
        key: { remoteJid, fromMe: true, id: msg.whatsapp_message_id },
      }),
    });
    if (!evoResp.ok) {
      const corpo = await evoResp.text().catch(() => '');
      console.error('Evolution API recusou editar a mensagem:', evoResp.status, corpo);
      res.status(502).json({ error: 'A Evolution API recusou editar essa mensagem (confira se a edição está liberada nas configurações da instância).' });
      return;
    }

    const quemEditou = (typeof senderName === 'string' && senderName.trim()) ? senderName.trim() : 'Atendente';
    const versoesAtuais = Array.isArray(msg.versions) ? msg.versions : (msg.text ? [{ text: msg.text, editedAt: null, editedBy: null }] : []);
    const novasVersoes = [...versoesAtuais, { text: textoNovo, editedAt: new Date().toISOString(), editedBy: quemEditou }];

    const patchResp = await fetch(`${SUPABASE_URL}/rest/v1/crm_messages?id=eq.${encodeURIComponent(messageId)}`, {
      method: 'PATCH',
      headers: { ...supabaseHeaders(), Prefer: 'return=minimal' },
      body: JSON.stringify({
        text: textoNovo,
        versions: novasVersoes,
        current_version_index: novasVersoes.length - 1,
        last_edited_at: new Date().toISOString(),
        last_edited_by: quemEditou,
      }),
    });
    if (!patchResp.ok) {
      console.error('Editou no WhatsApp mas falhou ao atualizar em crm_messages:', patchResp.status, await patchResp.text().catch(() => ''));
      res.status(502).json({ error: 'A mensagem foi editada no WhatsApp, mas não deu pra atualizar aqui no CRM. Atualize a página.' });
      return;
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Erro ao editar mensagem:', err);
    res.status(500).json({ error: 'Não foi possível editar a mensagem. Tente de novo.' });
  }
}

// --- rota=apagar (ex api/whatsapp-delete-message.js) ---
async function handleApagar(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const { messageId, senderName } = req.body || {};
  if (!messageId) {
    res.status(400).json({ error: 'Faltou o id da mensagem.' });
    return;
  }

  try {
    // Busca a linha pra pegar o whatsapp_message_id (necessario pra Evolution) e confirmar
    // que e uma mensagem MINHA (outgoing) — nao dá pra apagar mensagem do cliente pra ele.
    const buscaResp = await fetch(
      `${SUPABASE_URL}/rest/v1/crm_messages?id=eq.${encodeURIComponent(messageId)}&company_id=eq.${COMPANY_ID}&select=id,phone,direction,whatsapp_message_id,deleted_at,group_jid`,
      { headers: supabaseHeaders() }
    );
    const linhas = await buscaResp.json().catch(() => []);
    const msg = Array.isArray(linhas) ? linhas[0] : null;
    if (!msg) {
      res.status(404).json({ error: 'Mensagem não encontrada.' });
      return;
    }
    if (msg.direction !== 'outgoing') {
      res.status(403).json({ error: 'Só é possível apagar mensagens enviadas por você.' });
      return;
    }
    if (msg.deleted_at) {
      res.status(200).json({ ok: true, jaApagada: true });
      return;
    }
    if (!msg.whatsapp_message_id) {
      res.status(400).json({ error: 'Essa mensagem não tem id do WhatsApp (mensagem antiga demais) e não pode ser apagada para todos.' });
      return;
    }

    const grupoJid = msg.group_jid ? (String(msg.group_jid).includes('@') ? String(msg.group_jid) : `${msg.group_jid}@g.us`) : null;
    const remoteJid = grupoJid || `${msg.phone.replace(/\D/g, '')}@s.whatsapp.net`;
    const evoResp = await fetch(`${EVOLUTION_API_URL}/chat/deleteMessageForEveryone/${INSTANCE_NAME}`, {
      method: 'DELETE',
      headers: evolutionHeaders(),
      body: JSON.stringify({ id: msg.whatsapp_message_id, remoteJid, fromMe: true }),
    });
    if (!evoResp.ok) {
      const corpo = await evoResp.text().catch(() => '');
      console.error('Evolution API recusou apagar a mensagem:', evoResp.status, corpo);
      res.status(502).json({ error: 'A Evolution API recusou apagar essa mensagem.' });
      return;
    }

    const quemApagou = (typeof senderName === 'string' && senderName.trim()) ? senderName.trim() : 'Atendente';
    const patchResp = await fetch(`${SUPABASE_URL}/rest/v1/crm_messages?id=eq.${encodeURIComponent(messageId)}`, {
      method: 'PATCH',
      headers: { ...supabaseHeaders(), Prefer: 'return=minimal' },
      body: JSON.stringify({ deleted_at: new Date().toISOString(), deleted_by: quemApagou }),
    });
    if (!patchResp.ok) {
      console.error('Apagou no WhatsApp mas falhou ao marcar em crm_messages:', patchResp.status, await patchResp.text().catch(() => ''));
      res.status(502).json({ error: 'A mensagem foi apagada no WhatsApp, mas não deu pra atualizar aqui no CRM. Atualize a página.' });
      return;
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Erro ao apagar mensagem para todos:', err);
    res.status(500).json({ error: 'Não foi possível apagar a mensagem. Tente de novo.' });
  }
}

// --- rota=reagir (enviar ou remover reação na mensagem) ---
async function handleReagir(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const { messageId, reaction, senderName } = req.body || {};
  if (!messageId) {
    res.status(400).json({ error: 'Faltou o id da mensagem.' });
    return;
  }

  try {
    const buscaResp = await fetch(
      `${SUPABASE_URL}/rest/v1/crm_messages?id=eq.${encodeURIComponent(messageId)}&company_id=eq.${COMPANY_ID}&select=id,phone,direction,whatsapp_message_id,group_jid,versions`,
      { headers: supabaseHeaders() }
    );
    const linhas = await buscaResp.json().catch(() => []);
    const msg = Array.isArray(linhas) ? linhas[0] : null;
    if (!msg) {
      res.status(404).json({ error: 'Mensagem não encontrada.' });
      return;
    }
    if (!msg.whatsapp_message_id) {
      res.status(400).json({ error: 'Essa mensagem não tem identificador do WhatsApp.' });
      return;
    }

    const ehGrupo = !!msg.group_jid || (msg.phone && String(msg.phone).includes('@g.us'));
    const remoteJid = ehGrupo
      ? (msg.group_jid || `${String(msg.phone).replace('@g.us', '')}@g.us`)
      : `${normalizarTelefoneBR(String(msg.phone).replace(/\D/g, ''))}@s.whatsapp.net`;

    const emojiReaction = typeof reaction === 'string' ? reaction.trim() : '';

    // Envia reação via Evolution API
    try {
      const evoResp = await fetch(`${EVOLUTION_API_URL}/message/sendReaction/${INSTANCE_NAME}`, {
        method: 'POST',
        headers: evolutionHeaders(),
        body: JSON.stringify({
          key: {
            remoteJid,
            fromMe: msg.direction === 'outgoing',
            id: msg.whatsapp_message_id,
          },
          reaction: emojiReaction,
        }),
      });
      if (!evoResp.ok) {
        const corpo = await evoResp.text().catch(() => '');
        console.warn('[REACAO] Evolution retornou aviso:', evoResp.status, corpo);
      }
    } catch (evoErr) {
      console.warn('[REACAO] Erro ao chamar Evolution sendReaction:', evoErr);
    }

    // Atualiza crm_messages.versions com a lista de reações
    const versoesAtuais = Array.isArray(msg.versions) ? [...msg.versions] : [];
    let reacoesObj = versoesAtuais.find(v => v && v.type === 'reactions');
    if (!reacoesObj) {
      reacoesObj = { type: 'reactions', list: [] };
      versoesAtuais.push(reacoesObj);
    }
    const lista = Array.isArray(reacoesObj.list) ? [...reacoesObj.list] : [];
    const quem = senderName || 'Você';
    const indexExistente = lista.findIndex(r => r.fromMe === true);

    if (!emojiReaction) {
      if (indexExistente >= 0) lista.splice(indexExistente, 1);
    } else {
      const novaReacao = { emoji: emojiReaction, sender: quem, fromMe: true, at: new Date().toISOString() };
      if (indexExistente >= 0) lista[indexExistente] = novaReacao;
      else lista.push(novaReacao);
    }
    reacoesObj.list = lista;

    await fetch(`${SUPABASE_URL}/rest/v1/crm_messages?id=eq.${encodeURIComponent(messageId)}`, {
      method: 'PATCH',
      headers: { ...supabaseHeaders(), Prefer: 'return=minimal' },
      body: JSON.stringify({ versions: versoesAtuais }),
    });

    res.status(200).json({ ok: true, reactions: lista });
  } catch (err) {
    console.error('Erro ao reagir à mensagem:', err);
    res.status(500).json({ error: 'Não foi possível enviar a reação.' });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (!EVOLUTION_API_URL) {
    res.status(500).json({ error: 'Evolution API não configurada.' });
    return;
  }

  const rota = String(req.query?.rota || '');
  if (rota === 'apagar') {
    await handleApagar(req, res);
    return;
  }
  if (rota === 'reagir') {
    await handleReagir(req, res);
    return;
  }
  // default / rota === 'editar'
  await handleEditar(req, res);
}
