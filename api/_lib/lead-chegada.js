// LEAD NA CHEGADA DA MENSAGEM -- um lugar so (servidor), uma gravacao so por mensagem.
//
// Antes: o webhook gravava o lead em 2 PATCHes (ultima mensagem + ultima do cliente), buscava o lead
// de novo para a foto e de novo para o "Concluido", e CADA CRM aberto (PC, celular, colaboradores)
// tambem buscava e regravava o mesmo lead (App.tsx). Cada gravacao fazia todas as telas abertas
// recarregarem a lista de leads -- o maior gasto de saida do Supabase.
//
// Agora o webhook faz tudo aqui: 1 leitura do lead (so as colunas usadas) + 1 gravacao (PATCH ou
// INSERT, se o contato e novo). Tambem cria o lead quando ninguem esta com o CRM aberto.

import { variantesTelefoneBR } from './phone.js';

const COLUNAS = 'id,phone,full_name,status,funnel_id,funnel_stage_id,waiting_since,last_message_at,last_client_message_at,photo_url,source_type,order_summary,service_name,estimated_value,tracking,updated_at';

// Mesmo criterio do front (src/lib/phone.ts): nome vazio, generico ou so numero.
export function nomeEhPlaceholder(nome) {
  const n = String(nome || '').trim();
  if (!n) return true;
  if (/^(cliente|contato|contato sem nome|cliente de balc[aã]o)$/i.test(n)) return true;
  return /^\+?[\d\s()-]+$/.test(n);
}

const maisNova = (iso, atual) => {
  const a = Date.parse(iso);
  const b = atual ? Date.parse(atual) : NaN;
  return Number.isFinite(a) && (!Number.isFinite(b) || a > b);
};

// Etapas mudam pouco: guarda 5 min na memoria da funcao (economiza uma consulta por mensagem).
let cacheEtapas = null;
export function _limparCache() { cacheEtapas = null; }

export function criarLeadChegada({ url, chave, empresa, fetchFn = fetch }) {
  const h = { apikey: chave, Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' };
  const filtroFone = (phone) => `phone=in.(${variantesTelefoneBR(phone).join(',') || phone})`;

  async function etapas() {
    if (cacheEtapas && Date.now() - cacheEtapas.em < 5 * 60 * 1000) return cacheEtapas;
    const [rf, re] = await Promise.all([
      fetchFn(`${url}/rest/v1/funnels?company_id=eq.${empresa}&select=id,is_default&order=created_at.asc`, { headers: h }),
      fetchFn(`${url}/rest/v1/funnel_stages?select=id,name,funnel_id,order,is_initial,is_active&order=order.asc`, { headers: h }),
    ]);
    const funis = rf.ok ? await rf.json() : [];
    const todas = re.ok ? await re.json() : [];
    const idsFunis = new Set((funis || []).map(f => f.id));
    const lista = (todas || []).filter(e => idsFunis.has(e.funnel_id));
    const padrao = (funis || []).find(f => f.is_default) || (funis || [])[0] || null;
    let inicial = null;
    if (padrao) {
      const doPadrao = lista.filter(e => e.funnel_id === padrao.id);
      inicial = doPadrao.find(e => e.is_initial) || doPadrao[0] || null;
    }
    cacheEtapas = { em: Date.now(), lista, funilPadrao: padrao?.id || null, etapaInicial: inicial?.id || null };
    return cacheEtapas;
  }

  // Lead estava na etapa Concluido: volta para a 1a etapa ativa (nao concluida) do mesmo funil e guarda o servico no historico.
  function patchSaiDoConcluido(lead, info) {
    const etapa = info.lista.find(e => e.id === lead.funnel_stage_id);
    if (!etapa || !String(etapa.name || '').toLowerCase().includes('conclu')) return null;
    const funil = lead.funnel_id || etapa.funnel_id;
    const primeira = info.lista.find(e => e.funnel_id === funil && e.is_active !== false && !String(e.name || '').toLowerCase().includes('conclu'));
    if (!primeira) return null;
    const tracking = (lead.tracking && typeof lead.tracking === 'object') ? lead.tracking : {};
    const historico = Array.isArray(tracking.historicoServicos) ? tracking.historicoServicos : [];
    const servico = String(lead.order_summary || lead.service_name || tracking.orderSummary || '').trim();
    const novoHistorico = servico
      ? [{ servico, valor: lead.estimated_value != null ? Number(lead.estimated_value) : null, concluidoEm: lead.updated_at || new Date().toISOString() }, ...historico]
      : historico;
    return {
      funnel_id: funil, funnel_stage_id: primeira.id, archived: false, status: 'ENTRADA',
      order_summary: null, service_name: null, estimated_value: null,
      tracking: { ...tracking, orderSummary: null, historicoServicos: novoHistorico },
    };
  }

  async function buscarLeads(phone) {
    const r = await fetchFn(`${url}/rest/v1/leads?company_id=eq.${empresa}&${filtroFone(phone)}&select=${COLUNAS}`, { headers: h });
    if (!r.ok) throw new Error(`ler lead: ${r.status}`);
    return r.json();
  }

  async function patch(id, corpo) {
    const r = await fetchFn(`${url}/rest/v1/leads?id=eq.${id}`, { method: 'PATCH', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify(corpo) });
    if (!r.ok) throw new Error(`gravar lead: ${r.status} ${await r.text().catch(() => '')}`);
  }

  // Mensagem RECEBIDA do cliente (ou de grupo). Devolve o lead (antes da gravacao) para quem precisar (ex.: foto).
  async function mensagemRecebida({ phone, previa, textoPuro, createdAt, senderName, ehGrupo, nomeGrupo, novaMensagem = true, canal = 'WhatsApp' }) {
    const quando = createdAt || new Date().toISOString();
    let leads = await buscarLeads(phone);

    if (!leads.length) {
      if (!novaMensagem) return null; // reenvio de mensagem ja gravada: nunca cria lead
      const info = ehGrupo ? null : await etapas();
      const nome = ehGrupo ? (nomeGrupo || `Grupo ${phone}`) : (senderName || `+${phone}`);
      const novo = {
        company_id: empresa,
        funnel_id: ehGrupo ? null : info.funilPadrao,
        funnel_stage_id: ehGrupo ? null : info.etapaInicial,
        full_name: nome,
        whatsapp_name: ehGrupo ? nome : (senderName || ''),
        contact_name: ehGrupo ? nome : (senderName || ''),
        first_name: ehGrupo ? nome : (senderName || `+${phone}`).split(' ')[0],
        last_name: ehGrupo ? '' : ((senderName || '').split(' ').slice(1).join(' ') || ''),
        phone,
        source_type: canal,
        last_message_at: quando,
        last_message_text: previa,
        last_message_direction: 'incoming',
        last_client_message_text: textoPuro ?? previa,
        last_client_message_at: quando,
        estimated_value: 0,
        status: 'ENTRADA',
        waiting_since: quando,
        unread: true,
      };
      const r = await fetchFn(`${url}/rest/v1/leads`, { method: 'POST', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify(novo) });
      if (r.ok) return { criado: true };
      const corpo = await r.text().catch(() => '');
      // Outra mensagem do mesmo contato criou o lead ao mesmo tempo (indice unico): segue como lead existente.
      if (!(r.status === 409 || corpo.includes('23505'))) throw new Error(`criar lead: ${r.status} ${corpo}`);
      leads = await buscarLeads(phone);
      if (!leads.length) return null;
    }

    const info = ehGrupo ? null : await etapas();
    for (const lead of leads) {
      const corpo = {};
      const avanca = maisNova(quando, lead.last_message_at);
      if (avanca) {
        Object.assign(corpo, {
          last_message_at: quando, last_message_text: previa, last_message_direction: 'incoming',
          waiting_since: lead.waiting_since || quando, unread: true, archived: false,
          source_type: canal || lead.source_type || 'WhatsApp', updated_at: quando,
        });
      }
      if (maisNova(quando, lead.last_client_message_at)) {
        Object.assign(corpo, { last_client_message_at: quando, last_client_message_text: textoPuro ?? previa });
      }
      if (!ehGrupo && novaMensagem && avanca) {
        if (senderName) {
          corpo.whatsapp_name = senderName;
          if (nomeEhPlaceholder(lead.full_name)) {
            Object.assign(corpo, { full_name: senderName, first_name: senderName.split(' ')[0], last_name: senderName.split(' ').slice(1).join(' ') || '' });
          }
        }
        const saida = info && lead.status !== 'EXCLUIDO' ? patchSaiDoConcluido(lead, info) : null;
        if (saida) Object.assign(corpo, saida);
        else {
          if (!lead.status) corpo.status = 'ENTRADA';
          if (!lead.funnel_stage_id && info?.etapaInicial) Object.assign(corpo, { funnel_stage_id: info.etapaInicial, funnel_id: lead.funnel_id || info.funilPadrao });
        }
      }
      if (Object.keys(corpo).length) await patch(lead.id, corpo);
    }
    return { lead: leads[0] };
  }

  // Mensagem ENVIADA pela loja fora do CRM (celular) ou eco: so avanca a ultima mensagem da conversa.
  async function mensagemEnviada({ phone, text, createdAt }) {
    const quando = createdAt || new Date().toISOString();
    const leads = await buscarLeads(phone);
    for (const lead of leads) {
      if (!maisNova(quando, lead.last_message_at)) continue;
      await patch(lead.id, { last_message_at: quando, last_message_text: text, last_message_direction: 'outgoing', waiting_since: null, updated_at: new Date().toISOString() });
    }
    return { lead: leads[0] || null };
  }

  return { mensagemRecebida, mensagemEnviada };
}
