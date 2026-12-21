// FASE 3 passo 1 (chat ao vivo): busca o histórico de UMA conversa direto na Evolution API
// (chat/findMessages), formatado no MESMO formato que mapCrmMessageRow já devolve hoje em
// src/components/Modules.tsx -- pra trocar o mínimo possível de UI quando o passo 2 substituir
// a leitura de crm_messages por essa chamada.
//
// Por enquanto este endpoint SÓ é criado -- ainda não está ligado ao front (isso é o passo 2).
// crm_messages continua sendo gravado e lido normalmente até lá.
//
// POST /api/whatsapp-messages
// headers: x-user-id: <id do usuário logado>
// body: { phone: "5592999999999" }
// resposta: { ok: true, messages: [ {..no formato de mapCrmMessageRow..} ] }
import { EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME, SUPABASE_URL, SUPABASE_ANON_KEY, COMPANY_ID, APP_BASE_URL } from './_lib/whatsapp-config.js';
import { exigirUsuarioAutorizado } from './_lib/auth.js';
import { timestampParaIso } from './_lib/timestamp.js';
import { extrairTextoMensagem, avisoMensagemNaoSuportada, extrairInfoMidia, extrairContextoCitacao, citacaoDeContexto } from './_lib/wa-parse.js';
import { statusMaisAvancado, normalizarStatusEntrega } from './_lib/wa-status.js';
import { linkDoStatus } from './_lib/status-captura.js';

const supaHeaders = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` };

// Telefone de conversa individual vira remoteJid @s.whatsapp.net; telefone de GRUPO (dígitos
// do group_jid) precisa do @g.us -- mesma checagem que api/whatsapp-foto-perfil.js já faz,
// consultando whatsapp_groups em vez de confiar num campo "isGroup" que o front não manda.
export async function resolverRemoteJid(numero) {
  const g = await fetch(
    `${SUPABASE_URL}/rest/v1/whatsapp_groups?company_id=eq.${COMPANY_ID}&group_jid=eq.${numero}@g.us&select=id&limit=1`,
    { headers: supaHeaders }
  );
  if (g.ok) {
    const grupos = await g.json();
    if (Array.isArray(grupos) && grupos.length > 0) return { remoteJid: `${numero}@g.us`, ehGrupo: true };
  }
  return { remoteJid: `${numero}@s.whatsapp.net`, ehGrupo: false };
}

// O webhook normaliza o telefone (adiciona 55 e o nono digito) antes de gravar o lead, mas a
// Evolution guarda a mensagem sob o JID que o WhatsApp entregou: contatos antigos do Brasil
// continuam com o JID SEM o nono digito (55 + DDD + 8 digitos), e contatos em formato @lid
// (sem numero real no evento) ficam sob <lid>@lid. Com o JID calculado so a partir do telefone
// normalizado, a busca volta vazia e o chat abre sem nenhuma mensagem, mesmo com a notificacao
// (que vem do webhook) ja tendo chegado.
export function jidsAlternativos(numero, ehGrupo) {
  if (ehGrupo) return [];
  const lista = [];
  if (/^55\d{2}9\d{8}$/.test(numero)) {
    lista.push(`${numero.slice(0, 4)}${numero.slice(5)}@s.whatsapp.net`);
  }
  lista.push(`${numero}@lid`);
  return lista;
}

export async function buscarMensagensDoChat(evoHeaders, remoteJid, limit = 50, page = 1) {
  const r = await fetch(`${EVOLUTION_API_URL}/chat/findMessages/${INSTANCE_NAME}`, {
    method: 'POST',
    headers: evoHeaders,
    body: JSON.stringify({
      where: { key: { remoteJid } },
      limit: Number(limit) || 50,
      page: Number(page) || 1,
    }),
  });
  if (!r.ok) throw new Error(`Falha ao buscar mensagens na Evolution API (${r.status}).`);
  const data = await r.json();
  // A Evolution API costuma devolver { messages: { records: [...] } } ou uma lista direta,
  // dependendo da versao -- mesma tolerancia que api/whatsapp-import-history.js já usa.
  return data?.messages?.records || (Array.isArray(data) ? data : []);
}

// Traduz UM registro cru da Evolution/Baileys pro mesmo formato que mapCrmMessageRow devolve
// hoje (ver src/components/Modules.tsx) -- assim o front não muda a forma como renderiza a
// mensagem, só de onde ela veio.
function paraFormatoDoFront(msg, numero, ehGrupo) {
  const texto = extrairTextoMensagem(msg?.message) || avisoMensagemNaoSuportada(msg);
  if (!texto) return null;

  const whatsappMessageId = msg?.key?.id || null;
  const direction = msg?.key?.fromMe ? 'outgoing' : 'incoming';
  const createdAt = timestampParaIso(msg?.messageTimestamp) || new Date().toISOString();
  const midia = extrairInfoMidia(msg, APP_BASE_URL);
  const senderName = direction === 'outgoing'
    ? 'Celular'
    : (ehGrupo ? (msg?.pushName || '').trim() || undefined : undefined);

  const citacao = extrairContextoCitacao(msg?.message) || citacaoDeContexto(msg?.contextInfo);

  return {
    // Sem uuid de banco -- o whatsapp_message_id é o único identificador estável que a
    // Evolution devolve, então vira o "id" que o front usa (key de lista, etc).
    id: whatsappMessageId || `${numero}-${createdAt}`,
    companyId: COMPANY_ID,
    phone: numero,
    text: texto,
    direction,
    isNote: false,
    senderName,
    senderPhone: (ehGrupo && direction === 'incoming')
      ? (String(msg?.key?.participant || msg?.participant || '').endsWith('@lid')
          ? String(msg?.key?.participantAlt || msg?.key?.participantPn || '')
          : String(msg?.key?.participant || msg?.participant || '')).replace(/@.*$/, '').replace(/\D/g, '') || undefined
      : undefined,
    channel: 'WhatsApp',
    mediaUrl: midia?.mediaUrl,
    fileName: midia?.fileName,
    mediaContentType: midia?.contentType,
    quotedMessageId: citacao?.quotedMessageId || undefined,
    quotedText: citacao?.quotedText || undefined,
    quotedSender: citacao?.quotedSender || undefined,
    quotedMediaType: citacao?.quotedMediaType || undefined,
    // Transcrição não existe nesse formato ainda -- continua vivendo em crm_messages até a
    // Fase 4 (fila de transcrição em tabela própria). Sem isso aqui, áudio antigo re-buscado
    // por essa rota perde o texto já transcrito -- resolvido quando o passo 2 mesclar com
    // crm_messages, não neste endpoint isolado.
    // Tiques (so mensagem enviada por nos): a Evolution guarda o status na propria mensagem e/ou na lista MessageUpdate.
    deliveryStatus: direction === 'outgoing'
      ? (statusMaisAvancado([msg?.status, msg?.update?.status, ...(Array.isArray(msg?.MessageUpdate) ? msg.MessageUpdate.map((u) => u?.status) : [])]) || undefined)
      : undefined,
    deliveredAt: direction === 'outgoing' && Array.isArray(msg?.MessageUpdate)
      ? (timestampParaIso(msg.MessageUpdate.find((u) => normalizarStatusEntrega(u?.status) === 'delivered')?.dateTime || msg.MessageUpdate.find((u) => normalizarStatusEntrega(u?.status) === 'delivered')?.timestamp) || undefined)
      : undefined,
    readAt: direction === 'outgoing' && Array.isArray(msg?.MessageUpdate)
      ? (timestampParaIso(msg.MessageUpdate.find((u) => normalizarStatusEntrega(u?.status) === 'read')?.dateTime || msg.MessageUpdate.find((u) => normalizarStatusEntrega(u?.status) === 'read')?.timestamp) || undefined)
      : undefined,
    createdAt,
  };
}

// Um status (mensagem em status@broadcast) no formato usado pela faixa de status das Conversas.
function paraStatus(msg) {
  const m = msg?.message || {};
  if (m.protocolMessage || m.reactionMessage) return null;
  const id = msg?.key?.id; if (!id) return null;
  const deMim = !!msg?.key?.fromMe;
  let part = String(msg?.key?.participant || msg?.participant || '');
  if (part.endsWith('@lid')) part = String(msg?.key?.participantAlt || msg?.key?.participantPn || part);
  const telefone = deMim ? 'eu' : part.replace(/@.*$/, '').replace(/\D/g, '');
  if (!telefone) return null;
  const midia = extrairInfoMidia(msg, APP_BASE_URL);
  const tipo = m.imageMessage ? 'image' : m.videoMessage ? 'video' : m.audioMessage ? 'audio' : 'text';
  const texto = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '';
  const cor = m.extendedTextMessage?.backgroundArgb;
  const corFundo = typeof cor === 'number' ? `#${(cor >>> 0).toString(16).padStart(8, '0').slice(2)}` : null;
  return {
    id, deMim, telefone, nome: deMim ? 'Meu status' : (String(msg?.pushName || '').trim() || null),
    tipo, texto, corFundo, mediaUrl: tipo === 'text' ? null : (midia?.mediaUrl || `/api/whatsapp-media?messageId=${encodeURIComponent(id)}`),
    link: linkDoStatus(m),
    criadoEm: timestampParaIso(msg?.messageTimestamp) || new Date().toISOString(),
  };
}

export default async function handler(req, res) {
  // Backfill de tiques das mensagens antigas mora aqui dentro (limite de 12 funcoes do
  // plano Hobby): /api/whatsapp-backfill-status -> /api/whatsapp-messages?rota=backfill-status
  // (rewrite no vercel.json; o endereco publico nao muda). Import dinamico pra nao criar
  // ciclo: o handler do backfill importa os helpers deste arquivo.
  if (req.query?.rota === 'backfill-status') {
    const { default: handlerBackfill } = await import('./_lib/whatsapp-backfill-status-handler.js');
    return handlerBackfill(req, res);
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY) {
    res.status(200).json({ ok: false, notConfigured: true, messages: [], error: 'Evolution API não configurada.' });
    return;
  }
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  // Status do WhatsApp (últimas 24h): body { status: true }
  if (req.body?.status) {
    try {
      const evoHeaders = { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' };
      const registros = await buscarMensagensDoChat(evoHeaders, 'status@broadcast', 100, 1);
      const limite = Date.now() - 24 * 60 * 60 * 1000;
      // Status apagado pelo autor: chega como protocolMessage REVOKE apontando para o id do status.
      const apagados = new Set(registros
        .map((r) => r?.message?.protocolMessage)
        .filter((pm) => pm && (pm.type === 'REVOKE' || pm.type === 0))
        .map((pm) => pm?.key?.id).filter(Boolean));
      // + os guardados pelo webhook (api/_lib/status-captura.js), sem repetir; o guardado tem a mídia no Storage.
      const { statusGuardados } = await import('./_lib/status-captura.js');
      const guardados = await statusGuardados().catch(() => []);
      const porId = new Map();
      for (const x of registros.map(paraStatus)) if (x) porId.set(x.id, x);
      for (const g of guardados) porId.set(g.id, { ...(porId.get(g.id) || {}), ...g, mediaUrl: g.mediaUrl || porId.get(g.id)?.mediaUrl || null });
      // Autor em código escondido (@lid, 14+ dígitos): troca pelo telefone de verdade quando o CRM já aprendeu.
      const { telefoneDoLid } = await import('./_lib/ligacao.js');
      // Os que o CRM ainda não conhece: pergunta à Evolution (no máximo 12 por vez, em paralelo) e guarda.
      const lids = [...new Set([...porId.values()].filter((x) => x && x.telefone && x.telefone !== 'eu' && x.telefone.length > 13).map((x) => x.telefone))];
      const resolvidos = new Map();
      await Promise.all(lids.map(async (lid, k) => {
        let tel = await telefoneDoLid(`${lid}@lid`, { perguntar: false }).catch(() => null);
        if (!tel && k < 12) tel = await telefoneDoLid(`${lid}@lid`).catch(() => null);
        if (tel) resolvidos.set(lid, String(tel).replace(/\D/g, ''));
      }));
      for (const x of porId.values()) if (x && resolvidos.has(x.telefone)) x.telefone = resolvidos.get(x.telefone);
      let status = [...porId.values()].filter((x) => x && new Date(x.criadoEm).getTime() >= limite)
        .map((x) => (apagados.has(x.id) ? { ...x, apagado: true } : x))
        .sort((a, b) => new Date(a.criadoEm).getTime() - new Date(b.criadoEm).getTime());
      // Meus status: o CRM posta em lotes (várias cópias), mas aqui vira UMA postagem com todos os ids e quem viu.
      const { postagensRecentes, vistosRecentes, idsApagadosPeloCrm } = await import('./_lib/status-captura.js');
      const [postagens, vistos, apagadosCrm] = await Promise.all([postagensRecentes().catch(() => []), vistosRecentes().catch(() => new Map()), idsApagadosPeloCrm().catch(() => new Set())]);
      const grupoDoId = new Map();
      for (const p of postagens) for (const id of p.ids || []) grupoDoId.set(id, p.postId);
      const meus = status.filter((x) => x.deMim && !x.apagado && !apagadosCrm.has(x.id));
      const grupos = [];
      for (const x of meus) {
        const chave = grupoDoId.get(x.id);
        const t = new Date(x.criadoEm).getTime();
        let g = chave ? grupos.find((y) => y.postId === chave) : null;
        // Sem registro (postado antes desta versão): mesmo tipo + mesmo texto dentro de 3h = mesma postagem.
        if (!g && !chave) g = grupos.find((y) => !y.postId && y.tipo === x.tipo && (y.texto || '') === (x.texto || '') && t - y.t0 <= 3 * 3600 * 1000);
        if (!g) { g = { ...x, postId: chave || null, t0: t, ids: [], vistoPor: new Map() }; grupos.push(g); }
        g.ids.push(x.id);
        if (!g.mediaUrl && x.mediaUrl) g.mediaUrl = x.mediaUrl;
        for (const v of vistos.get(x.id) || []) if (!g.vistoPor.has(v.telefone) || v.em < g.vistoPor.get(v.telefone)) g.vistoPor.set(v.telefone, v.em);
      }
      const postagensMinhas = grupos.map(({ t0, vistoPor, ...g }) => ({
        ...g, vistos: [...vistoPor.entries()].map(([telefone, em]) => ({ telefone, em })).sort((a2, b2) => String(b2.em).localeCompare(String(a2.em))),
      }));
      status = [...status.filter((x) => !x.deMim), ...postagensMinhas]
        .sort((a2, b2) => new Date(a2.criadoEm).getTime() - new Date(b2.criadoEm).getTime());
      const amostra = status.slice(-3).map((x) => `${x.deMim ? 'eu' : `${String(x.telefone).length}dig`}/${x.tipo}/${x.criadoEm}`).join(' | ');
      console.log(`[status] evolution=${registros.length} guardados=${guardados.length} enviados=${status.length} meus=${status.filter((x) => x.deMim).length} contatos=${new Set(status.filter((x) => !x.deMim).map((x) => x.telefone)).size} amostra: ${amostra}`);
      res.status(200).json({ ok: true, status, apagados: [...apagados] });
    } catch (err) {
      console.error('[whatsapp-messages] status:', err?.message || err);
      res.status(200).json({ ok: false, status: [], error: 'Não foi possível buscar os status.' });
    }
    return;
  }

  const numero = String(req.body?.phone || '').replace(/\D/g, '');
  if (!numero) {
    res.status(400).json({ error: 'Faltou o telefone.' });
    return;
  }

  const limit = Math.min(100, Math.max(1, Number(req.body?.limit) || 50));
  const page = Math.max(1, Number(req.body?.page) || 1);
  const syncToDb = req.body?.syncToDb !== false;

  try {
    const { remoteJid, ehGrupo } = await resolverRemoteJid(numero);
    const evoHeaders = { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' };
    // A conversa pode estar guardada na Evolution sob outro JID que nao o calculado a partir do
    // telefone normalizado do CRM (ver jidsAlternativos). Tenta o principal e so cai nos
    // alternativos quando ele volta vazio -- caso normal continua sendo UMA chamada so.
    let registros = await buscarMensagensDoChat(evoHeaders, remoteJid, limit, page);
    if (registros.length === 0) {
      for (const jidAlt of jidsAlternativos(numero, ehGrupo)) {
        registros = await buscarMensagensDoChat(evoHeaders, jidAlt, limit, page).catch(() => []);
        if (registros.length > 0) break;
      }
    }

    const mensagens = registros
      .map((msg) => paraFormatoDoFront(msg, numero, ehGrupo))
      .filter(Boolean)
      // A Evolution costuma devolver mais recente primeiro -- o chat precisa de ordem
      // cronológica (mais antiga primeiro), igual ao .order('created_at', {ascending:true})
      // que loadMessages já usa hoje.
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    // Se solicitado ou por padrão, restaura no banco de dados para nunca mais perder o histórico
    if (syncToDb && mensagens.length > 0) {
      try {
        const rows = mensagens.map((m) => ({
          company_id: COMPANY_ID,
          phone: numero,
          text: m.text,
          direction: m.direction,
          sender_name: m.senderName || null,
          channel: 'WhatsApp',
          whatsapp_message_id: m.id || null,
          created_at: m.createdAt,
          media_url: m.mediaUrl || null,
          file_name: m.fileName || null,
          media_content_type: m.mediaContentType || null,
          is_note: false,
          delivery_status: m.deliveryStatus || null,
        }));

        await fetch(`${SUPABASE_URL}/rest/v1/crm_messages`, {
          method: 'POST',
          headers: {
            ...supaHeaders,
            'Content-Type': 'application/json',
            Prefer: 'resolution=ignore-duplicates,return=minimal',
          },
          body: JSON.stringify(rows),
        });
      } catch (errSync) {
        console.warn('[CRM] Aviso ao sincronizar mensagens no crm_messages:', errSync);
      }
    }

    res.status(200).json({ ok: true, messages: mensagens, totalReturned: mensagens.length });
  } catch (err) {
    console.error('Falha ao buscar histórico ao vivo da Evolution API:', err);
    res.status(500).json({ error: 'Erro ao buscar mensagens.' });
  }
}
