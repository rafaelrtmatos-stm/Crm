// Ponte entre o front-end (IntegracoesModule.tsx) e a Evolution API — o front nunca fala
// direto com a Evolution API (evita expor a API Key dela no navegador). Esse endpoint:
//
//  GET    /api/whatsapp-connect          -> cria a instancia (se nao existir) e devolve o QR Code
//  GET    /api/whatsapp-connect?numero=5593999999999 -> conexao por codigo de pareamento: devolve
//         o pairingCode pra digitar no WhatsApp do celular (Aparelhos conectados > Conectar com
//         numero de telefone), sem precisar escanear QR
//  GET    /api/whatsapp-connect?status=1 -> so consulta o status atual da conexao (usado no poll)
//  POST   /api/whatsapp-connect?reiniciar=1 -> reinicia a conexao (restart da instancia) SEM
//         desconectar o numero — destrava o socket quando ele fica zumbi ou preso em "connecting"
//  DELETE /api/whatsapp-connect          -> desconecta o numero (logout), mantendo a instancia pra reconectar depois
//
// Variaveis de ambiente necessarias (configurar em Vercel > Settings > Environment Variables):
//   EVOLUTION_API_URL  -> ex: https://sua-instancia.up.railway.app
//   EVOLUTION_API_KEY  -> chave de admin da sua Evolution API
//   EVOLUTION_WEBHOOK_SECRET -> mesmo segredo usado em api/whatsapp-webhook.js

import { EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_WEBHOOK_SECRET, INSTANCE_NAME, SUPABASE_URL, SUPABASE_ANON_KEY, evolutionHeaders } from './_lib/whatsapp-config.js';
import { exigirUsuarioAutorizado } from './_lib/auth.js';

// Eventos que a Evolution manda pro CRM. CALL = alguém ligando no WhatsApp (aviso "está ligando" no CRM).
const EVENTOS_WEBHOOK = ['CONNECTION_UPDATE', 'MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'MESSAGES_DELETE', 'SEND_MESSAGE', 'GROUPS_UPSERT', 'GROUP_UPDATE', 'PRESENCE_UPDATE', 'CALL'];

export default async function handler(req, res) {
  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY) {
    res.status(500).json({ error: 'Evolution API não configurada — falta EVOLUTION_API_URL/EVOLUTION_API_KEY nas variáveis de ambiente da Vercel.' });
    return;
  }

  // So um usuario logado do CRM pode conectar/desconectar o WhatsApp ou ver a
  // configuracao do webhook — sem isso, qualquer pessoa que descobrisse essa URL
  // conseguia desconectar o numero ou espiar a config da instancia.
  if (!(await exigirUsuarioAutorizado(req, res))) return;

  const headers = evolutionHeaders();

  try {
    // --- Desconectar o numero (logout) — a instancia continua existindo na Evolution API,
    // so "desloga" o WhatsApp dela, entao da pra conectar outro numero depois escaneando
    // um QR Code novo, sem precisar recriar nada ---
    if (req.method === 'DELETE') {
      const r = await fetch(`${EVOLUTION_API_URL}/instance/logout/${INSTANCE_NAME}`, { method: 'DELETE', headers });
      if (!r.ok) {
        const errBody = await r.text().catch(() => '');
        console.error('Evolution API recusou o logout:', errBody);
        // Bug conhecido da Evolution API (>= v2.3.x, sem correcao oficial ainda: ver
        // evolution-foundation/evolution-api#2567): o logout derruba a sessao do Baileys
        // com sucesso, mas quebra com HTTP 500 numa limpeza interna de mensagens antigas.
        // Confere o estado real da instancia antes de considerar que falhou de verdade —
        // se ja nao esta mais "open", o numero foi desconectado apesar do erro. Espera um
        // instante antes de checar, porque a transicao de estado pode nao ser imediata.
        // Se a Evolution API disser que a instancia nem existe mais (404), tambem trata
        // como ja desconectado — nao ha logout pendente pra algo que nao existe.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const instanciaNaoExiste = /does not exist/i.test(errBody);
        const stateRes = instanciaNaoExiste ? null : await fetch(`${EVOLUTION_API_URL}/instance/connectionState/${INSTANCE_NAME}`, { headers }).catch(() => null);
        const stateData = stateRes && stateRes.ok ? await stateRes.json().catch(() => null) : null;
        const estadoAtual = instanciaNaoExiste ? 'close' : (stateData?.instance?.state || stateData?.state);
        if (estadoAtual && estadoAtual !== 'open') {
          await fetch(`${SUPABASE_URL}/rest/v1/robozinho_config?on_conflict=company_id`, {
            method: 'POST',
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
            body: JSON.stringify({ company_id: 'rafa-arts', whatsapp_connection_status: estadoAtual, updated_at: new Date().toISOString() }),
          }).catch((err) => console.error('Falha ao sincronizar status no Supabase apos logout com erro conhecido:', err));
          res.status(200).json({ ok: true, recoveredFrom: 'evolution-500' });
          return;
        }
        // Nao conseguiu confirmar que desconectou de verdade — manda o motivo real (recortado)
        // na mensagem de erro, pra dar pra diagnosticar sem precisar abrir os logs da Vercel.
        const motivo = errBody ? errBody.slice(0, 300) : `estado atual: ${estadoAtual || 'desconhecido'}`;
        res.status(502).json({ error: `A Evolution API recusou desconectar o número. Detalhe: ${motivo}` });
        return;
      }
      // Logout deu certo de primeira (sem cair no bug conhecido acima) — precisa salvar o
      // status 'close' no Supabase aqui tambem, senao a tela do CRM continua "achando" que
      // esta conectado ate o proximo evento de CONNECTION_UPDATE chegar pelo webhook.
      await fetch(`${SUPABASE_URL}/rest/v1/robozinho_config?on_conflict=company_id`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({ company_id: 'rafa-arts', whatsapp_connection_status: 'close', updated_at: new Date().toISOString() }),
      }).catch((err) => console.error('Falha ao sincronizar status no Supabase apos logout:', err));
      res.status(200).json({ ok: true });
      return;
    }

    // --- Reiniciar a conexao (restart da instancia) — destrava o socket quando ele fica
    // zumbi: consta "open" mas nao recebe nada, ou preso em "connecting" sem sair do lugar
    // (aconteceu 2x em 21/12/2026 e so o restart via SSH destravou). NAO desconecta o numero:
    // a sessao fica salva na Evolution e a conexao se restabelece sozinha em ~30s. Se a
    // instancia estiver desconectada, o restart dispara o fluxo de conexao de novo — e a
    // resposta do restart pode trazer QR Code no corpo, que aqui e ignorado DE PROPOSITO:
    // so interessa o estado; quem mostra QR/codigo e o fluxo normal de conexao. ---
    if (req.method === 'POST' && req.query.reiniciar) {
      const r = await fetch(`${EVOLUTION_API_URL}/instance/restart/${INSTANCE_NAME}`, { method: 'POST', headers });
      if (!r.ok) {
        const errBody = await r.text().catch(() => '');
        console.error('Evolution API recusou o restart da instancia:', errBody.slice(0, 300));
        res.status(502).json({ error: 'A Evolution API recusou reiniciar a conexão. Tente de novo em alguns segundos.' });
        return;
      }
      // Espera um instante e confirma o estado real — o restart responde antes de a conexao
      // se restabelecer, entao o estado logo depois costuma ser "connecting" (subindo) ou o
      // estado em que a instancia ficou
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const stateRes = await fetch(`${EVOLUTION_API_URL}/instance/connectionState/${INSTANCE_NAME}`, { headers }).catch(() => null);
      const stateData = stateRes && stateRes.ok ? await stateRes.json().catch(() => null) : null;
      const estadoAtual = stateData?.instance?.state || stateData?.state || 'connecting';
      res.status(200).json({ ok: true, status: estadoAtual });
      return;
    }

    // --- Consultar status (usado pelo poll do modal) — TAMBEM salva no Supabase, servindo
    // como sincronizacao manual: se por algum motivo o webhook de CONNECTION_UPDATE nunca
    // chegou a salvar certo (ex: linha nao existia antes da correcao do upsert), consultar
    // o status aqui corrige sozinho, sem precisar desconectar/reconectar de novo ---
    if (req.query.status) {
      const r = await fetch(`${EVOLUTION_API_URL}/instance/connectionState/${INSTANCE_NAME}`, { headers });
      const data = await r.json();
      const estadoAtual = data?.instance?.state || data?.state || 'unknown';
      if (estadoAtual !== 'unknown') {
        await fetch(`${SUPABASE_URL}/rest/v1/robozinho_config?on_conflict=company_id`, {
          method: 'POST',
          headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify({ company_id: 'rafa-arts', whatsapp_connection_status: estadoAtual, updated_at: new Date().toISOString() }),
        }).catch((err) => console.error('Falha ao sincronizar status no Supabase:', err));
      }
      res.status(200).json({ status: estadoAtual });
      return;
    }

    // --- Garante que o webhook da Evolution manda TODOS os eventos que o CRM usa (ex.: CALL, que entrou
    // depois). Não troca a URL nem o modo do webhook: só acrescenta o que falta. Chamado pelo CRM 1x por
    // sessão (App.tsx). Se a consulta falhar, não mexe em nada. ---
    if (req.query.garantirEventos) {
      const r = await fetch(`${EVOLUTION_API_URL}/webhook/find/${INSTANCE_NAME}`, { headers }).catch(() => null);
      const atual = r && r.ok ? await r.json().catch(() => null) : null;
      const cfg = atual?.webhook || atual;
      const eventos = Array.isArray(cfg?.events) ? cfg.events.map((e) => String(e).toUpperCase()) : null;
      if (!cfg?.url || !eventos) { res.status(200).json({ ok: false, motivo: 'webhook não encontrado — nada alterado' }); return; }
      const faltando = EVENTOS_WEBHOOK.filter((e) => !eventos.includes(e));
      if (!faltando.length) { res.status(200).json({ ok: true, faltando: [] }); return; }
      const set = await fetch(`${EVOLUTION_API_URL}/webhook/set/${INSTANCE_NAME}`, {
        method: 'POST', headers,
        body: JSON.stringify({ webhook: {
          enabled: cfg.enabled !== false, url: cfg.url,
          headers: { 'x-webhook-secret': EVOLUTION_WEBHOOK_SECRET || '' },
          byEvents: !!(cfg.webhookByEvents ?? cfg.byEvents), base64: !!(cfg.webhookBase64 ?? cfg.base64),
          events: [...new Set([...eventos, ...faltando])],
        } }),
      }).catch((err) => { console.error('[whatsapp-connect] garantirEventos:', err?.message || err); return null; });
      res.status(200).json({ ok: !!set?.ok, faltando });
      return;
    }

    // --- Diagnostico: mostra a configuracao ATUAL do webhook salva na Evolution API, pra
    // conferir se esta apontando pro lugar certo (usar em /api/whatsapp-connect?webhookInfo=1) ---
    if (req.query.webhookInfo) {
      const r = await fetch(`${EVOLUTION_API_URL}/webhook/find/${INSTANCE_NAME}`, { headers });
      const data = await r.json();
      res.status(200).json({ webhookConfig: data });
      return;
    }

    // --- Conexao por codigo de pareamento (?numero=): valida o numero ANTES de mexer na
    // instancia. So digitos, com DDI+DDD: 13 caracteres (celular com 9 digitos) ou 12 (fixo).
    // Numero fora desse formato nem chega na Evolution — devolve 400 com a explicacao. ---
    let numeroPareamento = null;
    if (req.query.numero !== undefined) {
      const digitos = String(req.query.numero || '').replace(/\D/g, '');
      if (digitos.length < 12 || digitos.length > 13) {
        res.status(400).json({ error: 'Número inválido. Informe o número completo, com código do país e DDD, só dígitos (12 ou 13 números no total).' });
        return;
      }
      numeroPareamento = digitos;
    }

    // --- Fluxo normal: garante que a instancia existe, com o webhook configurado, e devolve o QR ---
    // 1) Tenta criar a instancia (se ja existir, a Evolution API devolve erro — ignora e segue)
    const siteUrl = `https://${req.headers.host}`;
    const webhookConfig = {
      url: `${siteUrl}/api/whatsapp-webhook`,
      headers: { 'x-webhook-secret': EVOLUTION_WEBHOOK_SECRET || '' },
      events: EVENTOS_WEBHOOK,
    };
    await fetch(`${EVOLUTION_API_URL}/instance/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        instanceName: INSTANCE_NAME,
        qrcode: true,
        integration: 'WHATSAPP-BAILEYS',
        webhook: webhookConfig,
      }),
    }).catch(() => {}); // se ja existir, tudo bem, so segue pro passo 1.5

    // 1.5) Garante o webhook configurado MESMO se a instancia ja existia de antes (o passo 1
    // acima so configura o webhook na CRIACAO — se a instancia foi criada antes dessa
    // configuracao existir, ou criada manualmente sem webhook, ela ficava "muda" pro CRM,
    // recebendo mensagem normal mas nunca avisando a gente). Roda sempre, sem depender do
    // resultado do passo 1.
    await fetch(`${EVOLUTION_API_URL}/webhook/set/${INSTANCE_NAME}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ webhook: { ...webhookConfig, enabled: true } }),
    }).catch((err) => console.error('Falha ao configurar webhook (instancia pode ja ter, ou API antiga):', err));

    // 2) Busca o QR Code atual da instancia — ou, se veio ?numero=, pede a conexao por codigo
    // de pareamento: a Evolution aceita ?phoneNumber=<so digitos com DDI> no mesmo endpoint e
    // devolve o pairingCode na resposta, pro usuario digitar no WhatsApp do celular em vez de
    // escanear o QR (util quando a camera nao le o QR ou o numero esta em outro aparelho)
    const connectUrl = numeroPareamento
      ? `${EVOLUTION_API_URL}/instance/connect/${INSTANCE_NAME}?phoneNumber=${numeroPareamento}`
      : `${EVOLUTION_API_URL}/instance/connect/${INSTANCE_NAME}`;
    const qrRes = await fetch(connectUrl, { headers });
    const qrData = await qrRes.json().catch(() => null);

    // No fluxo por numero, um erro da Evolution (instancia ja conectada, numero recusado etc)
    // precisa chegar no modal como erro legivel — sem isso o front so veria "sem codigo" e o
    // usuario ficaria sem saber o que houve. No fluxo por QR o comportamento segue o de sempre.
    if (numeroPareamento && !qrRes.ok) {
      const detalhe = String(qrData?.response?.message || qrData?.error || qrData?.message || '').slice(0, 200);
      console.error('Evolution API recusou a conexao por numero:', detalhe || qrRes.status);
      res.status(502).json({ error: `A Evolution não conseguiu gerar o código pra esse número.${detalhe ? ` Detalhe: ${detalhe}` : ''}` });
      return;
    }

    // A Evolution API costuma devolver o QR em base64 (as vezes ja com o prefixo data:image, as
    // vezes so o base64 puro, dependendo da versao) — normaliza os dois formatos aqui
    const qrRaw = qrData?.base64 || qrData?.qrcode?.base64 || null;
    const qrBase64 = qrRaw && !qrRaw.startsWith('data:') ? `data:image/png;base64,${qrRaw}` : qrRaw;
    const pairingCode = qrData?.pairingCode || qrData?.qrcode?.pairingCode || null;

    res.status(200).json({ qrCode: qrBase64, pairingCode, status: qrData?.instance?.state || 'connecting' });
  } catch (err) {
    console.error('Erro ao conectar com a Evolution API:', err);
    res.status(500).json({ error: 'Não foi possível conectar com a Evolution API. Confira se ela está no ar.' });
  }
}
