// Regras das etapas do funil (como os gatilhos de etapa do Kommo).
//
// Onde ficam: funnel_stages.automations.regras = [
//   { id, ativa, quando: ['mover', 'criar'], acao: { tipo, ... } }
// ]
//   quando: 'mover' = lead movido para a etapa · 'criar' = lead criado já nesta etapa
//   acao.tipo:
//     iniciar_bot      { botId }                 roda o bot (a regra conta como "ligar" o bot)
//     fechar_conversa  {}                        a próxima mensagem do cliente é conversa nova
//     criar_tarefa     { titulo, prazoHoras? }   tarefa no lead (Firestore 'tasks', igual à aba Tarefas)
//     concluir_tarefas {}                        conclui as tarefas abertas do lead
//     tag_add / tag_remove { valor }             etiquetas separadas por vírgula
//     responsavel      { userId }                muda o responsável do lead
//     mensagem         { texto, rapida? }        WhatsApp (aceita {variáveis} e mensagem rápida)
//
// Quem dispara: o trigger `leads_regras_etapa` (Postgres) anota em `etapa_eventos` quando o lead entra numa
// etapa que TEM regra ativa. Esta fila é executada pelo cron de 1 em 1 minuto (rota enviar-agendadas) e na
// hora, quando o CRM avisa (rota regras-etapa). Cada evento é "reservado" antes de rodar: nunca roda 2 vezes.

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { normalizarTelefoneBR } from './phone.js';
import { fecharConversa } from './conversa.js';
import { iniciarBotPorRegra, enviarMensagemPorRegra } from './bots.js';

// Tarefas ficam no Firestore (src/components/Modules.tsx → aba Tarefas). Chave pública do app web
// (é a mesma que vai no site); pode ser trocada pelas variáveis de ambiente.
const FIREBASE_PROJECT = process.env.FIREBASE_PROJECT_ID || 'gen-lang-client-0815588704';
const FIREBASE_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyA_sqxKy3v1G0NaBVS5sHTmJyAsCIXMQ9I';
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT}/databases/(default)/documents`;

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[regras-etapa] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}
const patchLead = (id, corpo) => rest(`leads?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ ...corpo, updated_at: new Date().toISOString() }) });

async function firestore(caminho, init = {}) {
  const sep = caminho.includes('?') ? '&' : '?';
  const r = await fetch(`${FIRESTORE}${caminho}${sep}key=${FIREBASE_KEY}`, { ...init, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[regras-etapa] firestore HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.json().catch(() => null);
}

async function criarTarefa(lead, acao) {
  const titulo = String(acao.titulo || '').trim() || 'Tarefa';
  const horas = Number(acao.prazoHoras) || 0;
  const fields = {
    companyId: { stringValue: COMPANY_ID },
    title: { stringValue: titulo },
    relatedType: { stringValue: 'lead' },
    relatedId: { stringValue: lead.id },
    assignedUserId: lead.responsible_user_id ? { stringValue: String(lead.responsible_user_id) } : { nullValue: null },
    createdAt: { timestampValue: new Date().toISOString() },
    origem: { stringValue: 'regra da etapa' },
  };
  if (horas > 0) fields.dueAt = { stringValue: new Date(Date.now() + horas * 3600000).toISOString() };
  await firestore('/tasks', { method: 'POST', body: JSON.stringify({ fields }) });
}

async function concluirTarefas(lead) {
  const linhas = await firestore(':runQuery', {
    method: 'POST',
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'tasks' }],
      where: { compositeFilter: { op: 'AND', filters: [
        { fieldFilter: { field: { fieldPath: 'companyId' }, op: 'EQUAL', value: { stringValue: COMPANY_ID } } },
        { fieldFilter: { field: { fieldPath: 'relatedId' }, op: 'EQUAL', value: { stringValue: lead.id } } },
      ] } },
      limit: 50,
    } }),
  });
  const agora = new Date().toISOString();
  for (const l of linhas || []) {
    const docu = l.document;
    if (!docu) continue;
    const feita = docu.fields?.completedAt && !('nullValue' in docu.fields.completedAt);
    if (feita) continue;
    const caminho = docu.name.split('/documents')[1];
    await firestore(`${caminho}?updateMask.fieldPaths=completedAt`, { method: 'PATCH', body: JSON.stringify({ fields: { completedAt: { timestampValue: agora } } }) });
    const agId = docu.fields?.agendamentoId?.stringValue;
    if (agId) await rest(`crm_agendamentos?id=eq.${agId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'concluido', updated_at: agora }) }).catch(() => null);
  }
}

async function executarAcao(lead, acao) {
  const dig = String(lead.phone || '').replace(/\D/g, '');
  const phone = dig && dig.length <= 13 ? normalizarTelefoneBR(dig) : ''; // grupos (ID longo) não recebem bot/mensagem
  const nome = lead.contact_name || lead.whatsapp_name || lead.full_name || '';
  switch (acao?.tipo) {
    case 'iniciar_bot':
      if (!phone || !acao.botId) return 'sem telefone ou bot';
      await iniciarBotPorRegra(phone, acao.botId, nome);
      return 'bot iniciado';
    case 'fechar_conversa':
      if (!phone) return 'sem telefone';
      await fecharConversa(phone);
      return 'conversa fechada';
    case 'mensagem':
      if (!phone || !(String(acao.texto || '').trim() || acao.rapida?.id)) return 'sem telefone ou mensagem';
      await enviarMensagemPorRegra(phone, { texto: acao.texto || '', rapida: acao.rapida || null }, { nome });
      return 'mensagem enviada';
    case 'criar_tarefa':
      await criarTarefa(lead, acao);
      return 'tarefa criada';
    case 'concluir_tarefas':
      await concluirTarefas(lead);
      return 'tarefas concluídas';
    case 'responsavel':
      if (!acao.userId) return 'sem responsável';
      await patchLead(lead.id, { responsible_user_id: acao.userId });
      return 'responsável trocado';
    case 'tag_add':
    case 'tag_remove': {
      const etiquetas = String(acao.valor || '').split(',').map((t) => t.trim()).filter(Boolean);
      if (!etiquetas.length) return 'sem etiqueta';
      const atuais = Array.isArray(lead.tags) ? lead.tags : [];
      const novas = acao.tipo === 'tag_remove' ? atuais.filter((t) => !etiquetas.includes(t)) : [...new Set([...atuais, ...etiquetas])];
      await patchLead(lead.id, { tags: novas });
      lead.tags = novas; // próximas regras do mesmo evento já veem as etiquetas novas
      return 'etiquetas';
    }
    default:
      return `ação desconhecida: ${acao?.tipo}`;
  }
}

async function processarEvento(ev) {
  const [leads, etapas] = await Promise.all([
    rest(`leads?id=eq.${ev.lead_id}&select=id,phone,tags,status,funnel_stage_id,responsible_user_id,contact_name,whatsapp_name,full_name&limit=1`),
    rest(`funnel_stages?id=eq.${ev.stage_id}&select=id,automations&limit=1`),
  ]);
  const lead = leads?.[0];
  if (!lead || lead.status === 'EXCLUIDO') return 'lead não existe';
  // Saiu da etapa antes de a regra rodar (moveram de novo): não roda a regra da etapa antiga.
  if (lead.funnel_stage_id !== ev.stage_id) return 'lead já saiu da etapa';
  const regras = (etapas?.[0]?.automations?.regras || []).filter((r) => r && r.ativa !== false && (r.quando || ['mover', 'criar']).includes(ev.evento));
  const feitos = [];
  for (const r of regras) {
    try { feitos.push(await executarAcao(lead, r.acao)); }
    catch (err) { feitos.push(`erro: ${err?.message || err}`); console.warn('[regras-etapa]', err?.message || err); }
  }
  return feitos.join(' · ').slice(0, 500) || 'nenhuma regra';
}

/** Roda os eventos pendentes (até `limite`, em ~`tempoMs`). Nunca lança erro. */
export async function processarRegrasEtapa({ limite = 10, tempoMs = 6000 } = {}) {
  const inicio = Date.now();
  let feitos = 0;
  try {
    const pendentes = await rest(`etapa_eventos?company_id=eq.${COMPANY_ID}&processado_em=is.null&select=id,lead_id,stage_id,evento&order=id.asc&limit=${limite}`);
    for (const ev of pendentes || []) {
      if (Date.now() - inicio > tempoMs) break;
      // Reserva: só quem conseguir marcar primeiro executa (cron e CRM podem chamar ao mesmo tempo).
      const reservado = await rest(`etapa_eventos?id=eq.${ev.id}&processado_em=is.null`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ processado_em: new Date().toISOString() }),
      }).catch(() => null);
      if (!reservado?.length) continue;
      const resultado = await processarEvento(ev).catch((err) => `erro: ${err?.message || err}`);
      await rest(`etapa_eventos?id=eq.${ev.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ resultado }) }).catch(() => null);
      feitos++;
    }
    // Limpeza: histórico de 15 dias basta.
    if (Math.random() < 0.05) {
      await rest(`etapa_eventos?processado_em=lt.${new Date(Date.now() - 15 * 86400000).toISOString()}`, { method: 'DELETE' }).catch(() => null);
    }
  } catch (err) {
    console.error('[regras-etapa] erro:', err?.message || err);
  }
  return feitos;
}
