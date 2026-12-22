// Painel "Consumo — Vercel e Supabase" (Integrações → Conexões, cartão ao lado do
// "Disco do Servidor"). Rota interna do despachante api/ai.js:
//   POST /api/consumo-nuvem  (reescrito no vercel.json pra /api/ai?rota=consumo-nuvem)
// Vive dentro do ai.js pelo MESMO motivo dos vizinhos: o plano Hobby da Vercel limita
// a 12 Serverless Functions e não cabe arquivo novo em api/.
//
// A leitura é SOB DEMANDA (o cartão chama ao abrir e no botão Atualizar) e usa tokens
// de leitura que ficam SÓ no servidor (variáveis de ambiente da Vercel):
//   VERCEL_API_TOKEN        token de acesso da Vercel (Bearer)
//   VERCEL_TEAM_ID          id da equipe dona do projeto do CRM (sem ele, a leitura
//                           tenta o escopo pessoal do token e o plano fica desconhecido)
//   SUPABASE_ACCESS_TOKEN   token de acesso da Management API do Supabase (Bearer)
//   SUPABASE_PROJECT_REF    ref do projeto (padrão: o projeto do CRM)
// Sem token de uma fonte, aquela fonte volta { configurado: false } e o cartão mostra
// o estado vazio — nunca erro feio e nunca número inventado. O que uma API não
// devolver, a métrica é OMITIDA (nada é estimado).
//
// Barras de progresso: só quando o PLANO é confirmado pela própria API da conta
// (Vercel: GET /v2/teams devolve billing.plan; Supabase: a organização devolve o
// plano). Aí valem as cotas publicadas do plano gratuito (Vercel Hobby: 100 GB de
// transferência, 1M de requisições de borda, 1M de execuções de função; Supabase
// Free: banco de 500 MB e storage de 1 GB). Plano pago ou desconhecido = só valor
// absoluto com o período, sem barra.
//
// Cada leitura com ao menos uma fonte configurada é gravada em robozinho_knowledge
// (company_id 'rafa-arts', tipo 'consumo_nuvem', JSON em `conteudo` e `campos`) —
// o cartão lê a última linha ao abrir e mostra com o carimbo da data, mesmo se os
// tokens forem removidos depois ou a consulta falhar na hora.

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { exigirUsuarioAutorizado } from './auth.js';

const TIMEOUT_MS = 8000;
const SUPABASE_REF_PADRAO = 'areqouezrbdubfutjzki';

const LIMITES_VERCEL_HOBBY = { transferenciaGb: 100, requisicoes: 1_000_000, funcoes: 1_000_000 };
const LIMITE_SUPABASE_FREE_BANCO_BYTES = 500 * 1024 * 1024;        // 500 MB
const LIMITE_SUPABASE_FREE_STORAGE_BYTES = 1024 * 1024 * 1024;    // 1 GB

async function fetchJson(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const msg = data?.message || data?.error?.message || `HTTP ${r.status}`;
    throw new Error(String(msg).slice(0, 160));
  }
  return data;
}

// Aceita número puro ou objeto com um campo numérico conhecido ({ value }, { total },
// { usage }, { count }) — os formatos de uso da Vercel variam por plano/versão da API.
function numeroDe(valor) {
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor;
  if (typeof valor === 'string' && valor.trim() && Number.isFinite(Number(valor))) return Number(valor);
  if (valor && typeof valor === 'object') {
    for (const chave of ['value', 'total', 'usage', 'count']) {
      const n = numeroDe(valor[chave]);
      if (n !== null) return n;
    }
  }
  return null;
}

function probe(obj, caminhos) {
  for (const caminho of caminhos) {
    let atual = obj;
    for (const parte of caminho.split('.')) {
      if (atual === null || typeof atual !== 'object') { atual = undefined; break; }
      atual = atual[parte];
    }
    const n = numeroDe(atual);
    if (n !== null) return n;
  }
  return null;
}

function paraIso(valor) {
  if (valor === null || valor === undefined) return null;
  const d = new Date(valor);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

// ---------------------------------------------------------------- Vercel
async function lerVercel() {
  const token = (process.env.VERCEL_API_TOKEN || '').trim();
  const teamId = (process.env.VERCEL_TEAM_ID || '').trim();
  if (!token) return { configurado: false, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: null, metricas: [] };
  const headers = { Authorization: `Bearer ${token}` };
  const fonte = { configurado: true, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: null, metricas: [] };
  try {
    // Plano da equipe (confirma o teto das barras) — falha aqui não derruba a leitura.
    if (teamId) {
      try {
        const team = await fetchJson(`https://api.vercel.com/v2/teams/${encodeURIComponent(teamId)}`, headers);
        const plano = team?.billing?.plan || team?.plan || team?.billingPlan || null;
        if (typeof plano === 'string' && plano) fonte.plano = plano.toLowerCase();
      } catch { /* segue sem plano: valores absolutos, sem barra */ }
    }

    const uso = await fetchJson(`https://api.vercel.com/v2/usage${teamId ? `?teamId=${encodeURIComponent(teamId)}` : ''}`, headers);
    if (!uso || typeof uso !== 'object') throw new Error('resposta vazia');

    fonte.periodoInicio = paraIso(uso.period?.from ?? uso.period?.start ?? null);
    fonte.periodoFim = paraIso(uso.period?.to ?? uso.period?.end ?? null);

    const hobby = fonte.plano === 'hobby';
    const rotuloLimite = 'limite do plano Hobby';
    const metricas = [];

    // Transferência: no /v2/usage o campo bandwidth vem em GB; se um dia vier em
    // bytes (bandwidthBytes), converte. Sem campo reconhecível, omite.
    let transferenciaGb = probe(uso, ['bandwidth', 'bandwidth.usage', 'bandwidth.total', 'bandwidth.value']);
    if (transferenciaGb === null) {
      const bytes = probe(uso, ['bandwidthBytes', 'bandwidth.bytes']);
      if (bytes !== null) transferenciaGb = bytes / 1e9;
    }
    if (transferenciaGb !== null) {
      metricas.push({ chave: 'transferencia', rotulo: 'Transferência', valor: transferenciaGb, unidade: 'GB', limite: hobby ? LIMITES_VERCEL_HOBBY.transferenciaGb : null, limiteRotulo: hobby ? rotuloLimite : null });
    }

    const requisicoes = probe(uso, ['edgeRequests', 'edgeRequests.count', 'edgeRequests.total', 'edgeRequest']);
    if (requisicoes !== null) {
      metricas.push({ chave: 'requisicoes_borda', rotulo: 'Requisições de borda', valor: requisicoes, unidade: 'contagem', limite: hobby ? LIMITES_VERCEL_HOBBY.requisicoes : null, limiteRotulo: hobby ? rotuloLimite : null });
    }

    const funcoes = probe(uso, ['serverlessFunctionInvocations', 'serverlessFunctionInvocations.count', 'serverlessFunctionInvocations.total', 'functionInvocations', 'functionInvocations.count']);
    if (funcoes !== null) {
      metricas.push({ chave: 'execucoes_funcao', rotulo: 'Execuções de função', valor: funcoes, unidade: 'contagem', limite: hobby ? LIMITES_VERCEL_HOBBY.funcoes : null, limiteRotulo: hobby ? rotuloLimite : null });
    }

    const duracaoGbH = probe(uso, ['serverlessFunctionExecution', 'serverlessFunctionExecution.usage', 'serverlessFunctionExecution.total']);
    if (duracaoGbH !== null) {
      metricas.push({ chave: 'duracao_funcao', rotulo: 'Duração de função', valor: duracaoGbH, unidade: 'GB-h', limite: null, limiteRotulo: null });
    }

    const builds = probe(uso, ['builds.count', 'builds']);
    if (builds !== null) {
      metricas.push({ chave: 'builds', rotulo: 'Builds no ciclo', valor: builds, unidade: 'contagem', limite: null, limiteRotulo: null });
    }
    const buildSeg = probe(uso, ['builds.duration']);
    if (buildSeg !== null) {
      metricas.push({ chave: 'build_minutos', rotulo: 'Tempo de build', valor: buildSeg / 60, unidade: 'min', limite: null, limiteRotulo: null });
    }

    const middleware = probe(uso, ['edgeMiddlewareInvocations', 'edgeMiddlewareInvocations.count', 'edgeMiddlewareInvocations.total']);
    if (middleware !== null) {
      metricas.push({ chave: 'middleware', rotulo: 'Chamadas de middleware', valor: middleware, unidade: 'contagem', limite: null, limiteRotulo: null });
    }

    fonte.metricas = metricas;
    return fonte;
  } catch (err) {
    console.error('[consumo-nuvem] Vercel:', err?.message || err);
    return { ...fonte, erro: 'Não foi possível ler a Vercel agora.', metricas: [] };
  }
}

// ---------------------------------------------------------------- Supabase
async function lerSupabase() {
  const token = (process.env.SUPABASE_ACCESS_TOKEN || '').trim();
  const ref = (process.env.SUPABASE_PROJECT_REF || SUPABASE_REF_PADRAO).trim();
  if (!token) return { configurado: false, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: null, metricas: [] };
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const base = `https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}`;
  const fonte = { configurado: true, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: 'Valores atuais', metricas: [] };
  try {
    const projeto = await fetchJson(base, headers);
    if (projeto?.name) fonte.projetoNome = String(projeto.name);
    if (projeto?.status) fonte.projetoStatus = String(projeto.status);

    // Plano: vive na organização dona do projeto. Falha aqui não derruba a leitura.
    const org = projeto?.organization_id || projeto?.organization_slug || null;
    if (org) {
      try {
        const orgData = await fetchJson(`https://api.supabase.com/v1/organizations/${encodeURIComponent(String(org))}`, headers);
        const planoBruto = orgData?.plan?.id || orgData?.plan?.name || (typeof orgData?.plan === 'string' ? orgData.plan : null) || orgData?.billing?.plan || null;
        if (planoBruto) fonte.plano = String(planoBruto).toLowerCase();
      } catch { /* segue sem plano: valores absolutos, sem barra */ }
    }
    const free = fonte.plano === 'free';
    const rotuloLimite = 'limite do plano Free';

    // Tamanhos EXATOS via SQL da Management API (pg_database_size e a soma dos
    // objetos do Storage). Consultas separadas: se uma falhar, a outra ainda volta.
    const sqlQuery = async (sql) => {
      const r = await fetch(`${base}/database/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query: sql }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const rows = await r.json().catch(() => null);
      const linha = Array.isArray(rows) ? rows[0] : null;
      const n = numeroDe(linha?.bytes);
      return n;
    };

    const metricas = [];
    const bancoBytes = await sqlQuery('select pg_database_size(current_database())::bigint as bytes').catch(() => null);
    if (bancoBytes !== null) {
      metricas.push({ chave: 'banco', rotulo: 'Banco de dados', valor: bancoBytes, unidade: 'bytes', limite: free ? LIMITE_SUPABASE_FREE_BANCO_BYTES : null, limiteRotulo: free ? rotuloLimite : null });
    }
    const storageBytes = await sqlQuery("select coalesce(sum((metadata->>'size')::bigint), 0)::bigint as bytes from storage.objects").catch(() => null);
    if (storageBytes !== null) {
      metricas.push({ chave: 'storage', rotulo: 'Arquivos (Storage)', valor: storageBytes, unidade: 'bytes', limite: free ? LIMITE_SUPABASE_FREE_STORAGE_BYTES : null, limiteRotulo: free ? rotuloLimite : null });
    }

    // Requisições aos serviços (REST/Auth/Storage/Realtime) — endpoint de analytics
    // da Management API. Formato varia: só entra se a soma for legível com segurança.
    try {
      const uso = await fetchJson(`${base}/analytics/endpoints/usage.api-counts`, headers);
      const itens = Array.isArray(uso) ? uso : (Array.isArray(uso?.data) ? uso.data : null);
      if (itens) {
        let total = 0;
        let leu = false;
        for (const item of itens) {
          if (!item || typeof item !== 'object') continue;
          const direto = numeroDe(item.total);
          if (direto !== null && (typeof item.service === 'string' || typeof item.name === 'string')) { total += direto; leu = true; continue; }
          for (const [chave, valor] of Object.entries(item)) {
            if (chave.endsWith('_count')) { const n = numeroDe(valor); if (n !== null) { total += n; leu = true; } }
          }
        }
        if (leu) metricas.push({ chave: 'requisicoes_api', rotulo: 'Requisições aos serviços', valor: total, unidade: 'contagem', limite: null, limiteRotulo: null });
      }
    } catch { /* métrica opcional: sem ela, o resto segue */ }

    if (!metricas.length && !fonte.projetoNome) throw new Error('resposta vazia');
    fonte.metricas = metricas;
    return fonte;
  } catch (err) {
    console.error('[consumo-nuvem] Supabase:', err?.message || err);
    return { ...fonte, erro: 'Não foi possível ler o Supabase agora.', metricas: [] };
  }
}

// ---------------------------------------------------------------- gravação
async function gravarLeitura(leitura) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/robozinho_knowledge`, {
    method: 'POST',
    headers: supabaseHeaders({ Prefer: 'return=minimal' }),
    body: JSON.stringify({
      company_id: COMPANY_ID,
      tipo: 'consumo_nuvem',
      titulo: 'Consumo Vercel + Supabase',
      conteudo: JSON.stringify(leitura),
      campos: leitura,
      status: 'approved',
      created_by_name: 'Consumo Nuvem',
      updated_at: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`gravar leitura HTTP ${r.status}`);
}

// ---------------------------------------------------------------- handler
export async function handleConsumoNuvem(req, res) {
  if (!(await exigirUsuarioAutorizado(req, res))) return;
  const [vercel, supabase] = await Promise.all([lerVercel(), lerSupabase()]);
  const configurado = Boolean(vercel.configurado || supabase.configurado);
  const leitura = { atualizadoEm: new Date().toISOString(), vercel, supabase };
  // Guarda a última leitura pro cartão mostrar com data mesmo sem token/offline.
  // Só grava quando há métrica de verdade: se as duas fontes falharem na mesma
  // rodada, a última leitura boa continua sendo a mais recente no banco.
  // Falha ao gravar não derruba a resposta — a leitura atual já está na mão.
  if (configurado && (vercel.metricas.length > 0 || supabase.metricas.length > 0)) {
    await gravarLeitura(leitura).catch((err) => console.warn('[consumo-nuvem] gravar leitura:', err?.message || err));
  }
  res.status(200).json({ configurado, ...leitura });
}
