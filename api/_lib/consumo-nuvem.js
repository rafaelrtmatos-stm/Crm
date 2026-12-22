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
//
// CICLO DO RAFAEL (pedido dele em 21/12/2026): o painel obedece ao ciclo que
// COMEÇA DIA 21 e FECHA DIA 20 (America/Santarem) — não ao período de faturamento
// da Vercel. As métricas acumulativas da Vercel (transferência, requisições,
// execuções/duração de função, builds, middleware) viram "consumo do ciclo" assim:
//   a) recorte por datas na API de usage — só é aceito como EXATO se a própria
//      resposta devolver o período igual à janela pedida (from/to conferidos);
//      a conta Hobby não documenta esse recorte no /v2/usage, então na prática
//      quem vale é o caminho (b);
//   b) delta pelas leituras salvas: valor atual do contador da API menos o valor
//      da leitura de referência (a última antes do início do ciclo, ou a
//      primeira depois dele). Sem referência utilizável, a métrica mantém o
//      valor do período da API com o selo "desde a 1ª leitura do painel" —
//      nunca rotulamos de "ciclo" um número que não é do ciclo.
// Cada métrica carrega `base`: 'ciclo' (valor já é do ciclo) ou 'periodo'
// (contador bruto do período da API). Só métricas 'periodo' servem de
// referência pras próximas leituras — valor de ciclo não é contador.
// Os tamanhos do Supabase (banco/storage) são FOTO ATUAL: ficam fora da conta do
// ciclo e seguem exibidos como "Valores atuais".

import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { exigirUsuarioAutorizado } from './auth.js';

const TIMEOUT_MS = 8000;
const SUPABASE_REF_PADRAO = 'areqouezrbdubfutjzki';

const LIMITES_VERCEL_HOBBY = { transferenciaGb: 100, requisicoes: 1_000_000, funcoes: 1_000_000 };
const LIMITE_SUPABASE_FREE_BANCO_BYTES = 500 * 1024 * 1024;        // 500 MB
const LIMITE_SUPABASE_FREE_STORAGE_BYTES = 1024 * 1024 * 1024;    // 1 GB

// Ciclo do Rafael: começa dia 21, fecha dia 20 (America/Santarem, UTC-3 fixo —
// o Brasil não tem mais horário de verão). Pra mudar o dia, é só esta constante.
const DIA_INICIO_CICLO = 21;
const FUSO_CICLO = 'America/Santarem';
// Leitura de referência "antes do início" só vale se não for velha demais: o
// contador da Vercel zera a cada período dela, e uma referência de outro
// período geraria delta sem sentido (o delta negativo também é barrado).
const JANELA_REFERENCIA_MS = 40 * 24 * 60 * 60 * 1000;

// Janela do ciclo vigente: início = dia 21 mais recente (mês atual se hoje já
// passou do dia 21 em Santarém, senão o mês anterior); fim = dia 20 do mês
// seguinte, 23:59:59 local. Devolve ISO + rótulo "21/12 a 20/01".
function janelaCiclo(agora = new Date()) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO_CICLO, year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(agora);
  const pega = (tipo) => Number(partes.find((p) => p.type === tipo)?.value);
  const ano = pega('year'); const mes = pega('month'); const dia = pega('day');
  let anoIni = ano; let mesIni = mes;
  if (dia < DIA_INICIO_CICLO) {
    mesIni -= 1;
    if (mesIni < 1) { mesIni = 12; anoIni -= 1; }
  }
  let anoFim = anoIni; let mesFim = mesIni + 1;
  if (mesFim > 12) { mesFim = 1; anoFim += 1; }
  const pad = (n) => String(n).padStart(2, '0');
  // Meia-noite local (UTC-3) = 03:00Z; fim = 1s antes da meia-noite do dia 21 seguinte.
  const inicio = new Date(Date.UTC(anoIni, mesIni - 1, DIA_INICIO_CICLO, 3, 0, 0));
  const fim = new Date(Date.UTC(anoFim, mesFim - 1, DIA_INICIO_CICLO, 3, 0, 0) - 1000);
  return {
    inicioIso: inicio.toISOString(),
    fimIso: fim.toISOString(),
    inicioMs: inicio.getTime(),
    rotulo: `${pad(DIA_INICIO_CICLO)}/${pad(mesIni)} a ${pad(DIA_INICIO_CICLO - 1)}/${pad(mesFim)}`,
  };
}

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

// ------------------------------------------------- histórico de leituras
// Lê as leituras já gravadas (tipo 'consumo_nuvem') pra achar, por métrica da
// Vercel, o contador de referência do ciclo. Só entram métricas com base
// 'periodo' (contador bruto da API) — leitura antiga do painel, sem o campo
// `base`, também é contador bruto. Devolve [{ ts, valores: { chave: valor } }]
// da mais recente pra mais antiga.
async function lerHistoricoLeituras() {
  const url = `${SUPABASE_URL}/rest/v1/robozinho_knowledge`
    + `?company_id=eq.${encodeURIComponent(COMPANY_ID)}&tipo=eq.consumo_nuvem`
    + '&select=conteudo,campos,created_at&order=created_at.desc&limit=60';
  const r = await fetch(url, { headers: supabaseHeaders(), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`histórico HTTP ${r.status}`);
  const rows = await r.json().catch(() => null);
  if (!Array.isArray(rows)) return [];
  const leituras = [];
  for (const row of rows) {
    let obj = null;
    if (typeof row?.conteudo === 'string' && row.conteudo.trim()) {
      try { obj = JSON.parse(row.conteudo); } catch { obj = null; }
    }
    if (!obj || typeof obj !== 'object') {
      const campos = row?.campos;
      if (campos && typeof campos === 'object') obj = campos;
      else if (typeof campos === 'string' && campos.trim()) {
        try { obj = JSON.parse(campos); } catch { obj = null; }
      }
    }
    const metricas = Array.isArray(obj?.vercel?.metricas) ? obj.vercel.metricas : null;
    if (!metricas) continue;
    const tsBruto = typeof obj?.atualizadoEm === 'string' && obj.atualizadoEm ? obj.atualizadoEm : row?.created_at;
    const ts = tsBruto ? new Date(tsBruto).getTime() : NaN;
    if (!Number.isFinite(ts)) continue;
    const valores = {};
    for (const m of metricas) {
      if (!m || typeof m.chave !== 'string') continue;
      if (m.base === 'ciclo') continue; // valor de ciclo não é contador bruto
      const n = numeroDe(m.valor);
      if (n !== null) valores[m.chave] = n;
    }
    if (Object.keys(valores).length) leituras.push({ ts, valores });
  }
  return leituras;
}

// Referência de uma métrica pro delta do ciclo: a leitura mais recente ANTES
// do início (dentro da janela de sanidade) ou, se não houver, a PRIMEIRA
// leitura depois do início. Sem nenhuma das duas, null (sem delta possível).
function referenciaDaMetrica(historico, chave, inicioMs) {
  let antes = null;
  let depois = null;
  for (const leitura of historico) { // historico vem do mais recente pro mais antigo
    if (!(chave in leitura.valores)) continue;
    if (leitura.ts <= inicioMs) {
      if (!antes) antes = leitura; // primeira encontrada = a mais recente antes
    } else {
      depois = leitura; // segue até o fim: a última encontrada é a primeira depois
    }
  }
  if (antes && inicioMs - antes.ts <= JANELA_REFERENCIA_MS) return antes.valores[chave];
  if (depois) return depois.valores[chave];
  if (antes) return antes.valores[chave];
  return null;
}

// ---------------------------------------------------------------- Vercel
async function lerVercel(janela) {
  const token = (process.env.VERCEL_API_TOKEN || '').trim();
  const teamId = (process.env.VERCEL_TEAM_ID || '').trim();
  if (!token) return { configurado: false, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: null, selo: null, exatoCiclo: false, metricas: [] };
  const headers = { Authorization: `Bearer ${token}` };
  const fonte = { configurado: true, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: null, selo: null, exatoCiclo: false, metricas: [] };
  try {
    // Plano da equipe (confirma o teto das barras) — falha aqui não derruba a leitura.
    if (teamId) {
      try {
        const team = await fetchJson(`https://api.vercel.com/v2/teams/${encodeURIComponent(teamId)}`, headers);
        const plano = team?.billing?.plan || team?.plan || team?.billingPlan || null;
        if (typeof plano === 'string' && plano) fonte.plano = plano.toLowerCase();
      } catch { /* segue sem plano: valores absolutos, sem barra */ }
    }

    // Caminho (a) do ciclo: pede o usage JÁ recortado na janela do Rafael
    // (from/to). Só é tratado como exato se a API devolver o período igual ao
    // pedido — sem essa prova, os números são os contadores do período dela e
    // quem manda é o delta das leituras (caminho b, em aplicarCicloVercel).
    // Se a chamada com from/to der erro HTTP, tenta de novo sem os parâmetros.
    const qs = new URLSearchParams();
    if (teamId) qs.set('teamId', teamId);
    const urlBase = 'https://api.vercel.com/v2/usage';
    let uso = null;
    try {
      const qsRecorte = new URLSearchParams(qs);
      qsRecorte.set('from', janela.inicioIso);
      qsRecorte.set('to', new Date().toISOString());
      uso = await fetchJson(`${urlBase}?${qsRecorte.toString()}`, headers);
    } catch {
      uso = await fetchJson(`${urlBase}${qs.toString() ? `?${qs.toString()}` : ''}`, headers);
    }
    if (!uso || typeof uso !== 'object') throw new Error('resposta vazia');

    const apiInicio = paraIso(uso.period?.from ?? uso.period?.start ?? null);
    const apiFim = paraIso(uso.period?.to ?? uso.period?.end ?? null);
    const TOLERANCIA_MS = 48 * 60 * 60 * 1000;
    const agoraMs = Date.now();
    fonte.exatoCiclo = Boolean(
      apiInicio && apiFim
      && Math.abs(new Date(apiInicio).getTime() - janela.inicioMs) <= TOLERANCIA_MS
      && (Math.abs(new Date(apiFim).getTime() - agoraMs) <= TOLERANCIA_MS
        || Math.abs(new Date(apiFim).getTime() - new Date(janela.fimIso).getTime()) <= TOLERANCIA_MS),
    );
    if (fonte.exatoCiclo) {
      fonte.periodoInicio = janela.inicioIso;
      fonte.periodoFim = janela.fimIso;
    } else {
      fonte.periodoInicio = apiInicio;
      fonte.periodoFim = apiFim;
    }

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

    // Recorte exato confirmado: os valores JÁ são do ciclo. Sem a confirmação,
    // são contadores do período da API ('periodo') — o delta do ciclo é
    // aplicado depois, em aplicarCicloVercel, com o histórico de leituras.
    for (const m of metricas) m.base = fonte.exatoCiclo ? 'ciclo' : 'periodo';
    fonte.metricas = metricas;
    return fonte;
  } catch (err) {
    console.error('[consumo-nuvem] Vercel:', err?.message || err);
    return { ...fonte, erro: 'Não foi possível ler a Vercel agora.', metricas: [] };
  }
}

// Caminho (b) do ciclo: transforma os contadores do período da Vercel em
// consumo do ciclo do Rafael pelo delta contra a leitura de referência.
// Métrica sem referência utilizável (ou com delta negativo, sinal de que o
// contador da Vercel zerou entre as leituras) mantém o valor do período da
// API, com o selo discreto — nunca é apresentada como consumo do ciclo.
async function aplicarCicloVercel(fonte, janela) {
  if (!fonte.configurado || fonte.exatoCiclo || !fonte.metricas.length) return fonte;
  const apiInicio = fonte.periodoInicio;
  const apiFim = fonte.periodoFim;
  let historico = [];
  try {
    historico = await lerHistoricoLeituras();
  } catch (err) {
    console.warn('[consumo-nuvem] histórico pro ciclo:', err?.message || err);
  }
  let algumaCiclo = false;
  let algumaPeriodo = false;
  for (const m of fonte.metricas) {
    const ref = referenciaDaMetrica(historico, m.chave, janela.inicioMs);
    const delta = ref !== null ? m.valor - ref : null;
    if (delta !== null && delta >= 0) {
      m.valor = Math.round(delta * 10000) / 10000;
      m.base = 'ciclo';
      algumaCiclo = true;
    } else {
      algumaPeriodo = true; // mantém valor e base 'periodo'
    }
  }
  if (algumaCiclo) {
    // A janela exibida passa a ser o ciclo do Rafael; a barra de limite (já
    // embutida na métrica) mede esse consumo do ciclo contra a cota do plano.
    fonte.periodoInicio = janela.inicioIso;
    fonte.periodoFim = janela.fimIso;
    fonte.periodoRotulo = null;
    if (algumaPeriodo) fonte.selo = 'desde a 1ª leitura do painel';
  } else if (algumaPeriodo) {
    // Nenhum delta possível: mostra o período da própria Vercel, com o selo.
    const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO_CICLO }) : null);
    const de = fmt(apiInicio); const ate = fmt(apiFim);
    fonte.periodoInicio = null;
    fonte.periodoFim = null;
    fonte.periodoRotulo = `Período da Vercel${de && ate ? `: ${de} a ${ate}` : ''} — desde a 1ª leitura do painel`;
  }
  return fonte;
}

// ---------------------------------------------------------------- Supabase
async function lerSupabase() {
  const token = (process.env.SUPABASE_ACCESS_TOKEN || '').trim();
  const ref = (process.env.SUPABASE_PROJECT_REF || SUPABASE_REF_PADRAO).trim();
  if (!token) return { configurado: false, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: null, selo: null, metricas: [] };
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const base = `https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}`;
  const fonte = { configurado: true, plano: null, periodoInicio: null, periodoFim: null, periodoRotulo: 'Valores atuais', selo: null, metricas: [] };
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
  const janela = janelaCiclo();
  const [vercelBruta, supabase] = await Promise.all([lerVercel(janela), lerSupabase()]);
  const vercel = await aplicarCicloVercel(vercelBruta, janela);
  const configurado = Boolean(vercel.configurado || supabase.configurado);
  const leitura = {
    atualizadoEm: new Date().toISOString(),
    ciclo: { inicio: janela.inicioIso, fim: janela.fimIso, rotulo: janela.rotulo },
    vercel,
    supabase,
  };
  // Guarda a última leitura pro cartão mostrar com data mesmo sem token/offline.
  // Só grava quando há métrica de verdade: se as duas fontes falharem na mesma
  // rodada, a última leitura boa continua sendo a mais recente no banco.
  // Falha ao gravar não derruba a resposta — a leitura atual já está na mão.
  if (configurado && (vercel.metricas.length > 0 || supabase.metricas.length > 0)) {
    await gravarLeitura(leitura).catch((err) => console.warn('[consumo-nuvem] gravar leitura:', err?.message || err));
  }
  res.status(200).json({ configurado, ...leitura });
}
