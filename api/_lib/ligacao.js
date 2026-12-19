// Ligação no WhatsApp (evento CALL da Evolution) → aviso no CRM.
// O CRM não atende (isso só no celular); ele AVISA, mesmo com o celular desligado:
//   - robozinho_knowledge tipo 'ligacao' (titulo = id da ligação; campos { phone, lid, video, status, em, fimEm })
//     → o CRM aberto mostra o cartão "Ligação recebida" (App.tsx) e o histórico (HistoricoLigacoes.tsx).
//     Vale também para número oculto (@lid), aparecendo como "Ligação de contato desconhecido".
//   - Se o telefone for conhecido, também grava "📞 Ligação recebida" na conversa (crm_messages,
//     content_type 'call'): sobe a conversa e cria a notificação do sino.
// Número oculto (@lid): o WhatsApp novo esconde o telefone. Tenta descobrir pelo próprio evento ou pelo
// mapa lid → telefone aprendido das mensagens (aprenderLid, chamado pelo webhook).
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders, EVOLUTION_API_URL, EVOLUTION_API_KEY, INSTANCE_NAME } from './whatsapp-config.js';
import { normalizarTelefoneBR } from './phone.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders(init.headers || {}), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`[ligacao] ${caminho.split('?')[0]} HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

export const TEXTO_LIGACAO = (video) => `📞 Ligação ${video ? 'de vídeo ' : ''}recebida`;
const FIM = new Set(['accept', 'reject', 'timeout', 'terminate']);
const soDigitos = (jid) => String(jid || '').replace(/@.*$/, '').replace(/\D/g, '');

// Guarda lid → telefone quando uma mensagem traz os dois (key.remoteJid @lid + remoteJidAlt/senderPn).
export async function aprenderLid(lidJid, telefoneJid) {
  const lid = soDigitos(lidJid);
  const phone = normalizarTelefoneBR(soDigitos(telefoneJid));
  if (!lid || !phone) return;
  cacheLid.set(lid, { phone, em: Date.now() });
  const ja = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.lid_telefone&titulo=eq.${lid}&select=id,conteudo&limit=1`).catch(() => null);
  if (ja?.[0]?.conteudo === phone) return;
  if (ja?.[0]) await rest(`robozinho_knowledge?id=eq.${ja[0].id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ conteudo: phone, updated_at: new Date().toISOString() }) }).catch(() => null);
  else await rest('robozinho_knowledge', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'lid_telefone', titulo: lid, conteudo: phone, campos: {}, status: 'approved' }) }).catch(() => null);
  await vincularLigacoesDoLid(lid, phone).catch((err) => console.warn('[ligacao] vincular lid:', err?.message || err));
}

// Ligou com número oculto ("contato desconhecido") e depois mandou mensagem: agora que sabemos o telefone
// daquele código, as ligações dos últimos 30 dias sem telefone ganham o número: a lista de ligações e a
// chamada perdida passam a mostrar quem foi (nome do contato) no lugar de "contato desconhecido".
// (Não cria mensagem na conversa: dispararia notificação nova e trocaria a "última mensagem" do lead.)
async function vincularLigacoesDoLid(lid, phone) {
  const desde = encodeURIComponent(new Date(Date.now() - 30 * 86400000).toISOString());
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.ligacao&campos->>lid=eq.${lid}&created_at=gt.${desde}&select=id,titulo,campos&limit=50`).catch(() => null);
  const semTelefone = (linhas || []).filter((r) => !r.campos?.phone);
  if (!semTelefone.length) return;
  const avisadas = new Set();
  for (const r of semTelefone) {
    await rest(`robozinho_knowledge?id=eq.${r.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ campos: { ...r.campos, phone }, updated_at: new Date().toISOString() }) }).catch(() => null);
    avisadas.add(r.titulo);
  }
  console.log(`[ligacao] ${avisadas.size} ligação(ões) de número oculto agora identificadas (***${phone.slice(-4)})`);
}

// Procura um telefone (...@s.whatsapp.net) em qualquer lugar da resposta da Evolution (o nome do campo
// muda de versão para versão: remoteJidAlt, senderPn, phoneNumber, jid...). Ignora o próprio número da loja.
function acharTelefoneNaResposta(dados, ignorar = []) {
  const vistos = new Set();
  const pilha = [dados];
  while (pilha.length) {
    const v = pilha.pop();
    if (!v) continue;
    if (typeof v === 'string') {
      const m = /^(\d{10,15})@s\.whatsapp\.net$/.exec(v);
      if (m && !ignorar.includes(m[1])) return m[1];
      continue;
    }
    if (typeof v === 'object' && !vistos.has(v)) {
      vistos.add(v);
      for (const x of Array.isArray(v) ? v : Object.values(v)) pilha.push(x);
    }
  }
  return null;
}

// Pergunta à Evolution quem é o código escondido: no contato (findContacts) e nas mensagens já trocadas
// com ele (findMessages — a mensagem guarda o telefone verdadeiro junto). Cada tentativa tem 4 s.
let numeroDaLoja = null; // número do próprio WhatsApp (nunca é "quem ligou")
async function perguntarEvolution(lidJid) {
  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY) return null;
  const headers = { apikey: EVOLUTION_API_KEY, 'Content-Type': 'application/json' };
  const lidDigitos = soDigitos(lidJid);
  if (numeroDaLoja === null) {
    const r = await fetch(`${EVOLUTION_API_URL}/instance/fetchInstances?instanceName=${INSTANCE_NAME}`, { headers, signal: AbortSignal.timeout(4000) }).catch(() => null);
    numeroDaLoja = (r && r.ok ? acharTelefoneNaResposta(await r.json().catch(() => null)) : null) || '';
  }
  const tentativas = [
    ['chat/findContacts', { where: { id: lidJid } }],
    ['chat/findContacts', { where: { remoteJid: lidJid } }],
    ['chat/findMessages', { where: { key: { remoteJid: lidJid } }, limit: 5 }],
    ['chat/findChats', { where: { remoteJid: lidJid } }],
  ];
  for (const [rota, corpo] of tentativas) {
    try {
      const r = await fetch(`${EVOLUTION_API_URL}/${rota}/${INSTANCE_NAME}`, { method: 'POST', headers, body: JSON.stringify(corpo), signal: AbortSignal.timeout(4000) });
      if (!r.ok) { console.log(`[CRM WEBHOOK] ligação: ${rota} HTTP ${r.status}`); continue; }
      const dados = await r.json().catch(() => null);
      // Só aceita registros que sejam DESSE código (se a Evolution ignorar o filtro e devolver tudo,
      // não pega o telefone de outra pessoa).
      const lista = Array.isArray(dados) ? dados : (dados?.messages?.records || dados?.records || dados?.contacts || (dados ? [dados] : []));
      const doLid = lista.filter((x) => JSON.stringify(x || {}).includes(lidDigitos));
      const achou = acharTelefoneNaResposta(doLid, [numeroDaLoja].filter(Boolean));
      console.log(`[CRM WEBHOOK] ligação: ${rota} ${achou ? 'achou o telefone' : 'sem telefone'}`);
      if (achou) return achou;
    } catch (err) {
      console.log(`[CRM WEBHOOK] ligação: ${rota} falhou (${err?.message || err})`);
    }
  }
  return null;
}

// Código escondido (@lid) → telefone. Ordem: mapa aprendido das mensagens → Evolution (e aprende).
// Guarda na memória da função por 30 min (inclusive "não achou"): a presença (digitando...) chega
// várias vezes por minuto e não pode virar uma consulta à Evolution a cada aviso.
const cacheLid = new Map();
export async function telefoneDoLid(lidJid, { perguntar = true } = {}) {
  const lid = soDigitos(lidJid);
  if (!lid) return null;
  const memo = cacheLid.get(lid);
  if (memo && Date.now() - memo.em < 30 * 60 * 1000) return memo.phone;
  let phone = null;
  const m = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.lid_telefone&titulo=eq.${lid}&select=conteudo&limit=1`).catch(() => null);
  if (m?.[0]?.conteudo) phone = m[0].conteudo;
  else if (perguntar) {
    const daEvolution = await perguntarEvolution(`${lid}@lid`);
    if (daEvolution) {
      phone = normalizarTelefoneBR(daEvolution);
      await aprenderLid(`${lid}@lid`, `${phone}@s.whatsapp.net`).catch(() => null);
    }
  }
  cacheLid.set(lid, { phone, em: Date.now() });
  return phone;
}
export function _limparCacheLid() { cacheLid.clear(); }

async function telefoneDaLigacao(c) {
  const jid = String(c?.from || c?.chatId || '');
  if (jid.endsWith('@s.whatsapp.net')) return { phone: normalizarTelefoneBR(soDigitos(jid)), lid: null };
  const lid = jid.endsWith('@lid') ? soDigitos(jid) : null;
  // Algumas versões mandam o telefone junto (nomes variam).
  for (const alt of [c?.callerPn, c?.fromPn, c?.from_pn, c?.senderPn, c?.phoneNumber, c?.remoteJidAlt, c?.chatIdAlt]) {
    if (alt && String(alt).includes('@s.whatsapp.net')) return { phone: normalizarTelefoneBR(soDigitos(alt)), lid };
  }
  if (lid) {
    // Mapa aprendido; se não conhecer, pergunta à Evolution e guarda para as próximas.
    const phone = await telefoneDoLid(`${lid}@lid`);
    if (phone) return { phone, lid };
  }
  return { phone: null, lid };
}

/** body.data do evento CALL (objeto ou lista). Nunca lança erro. */
export async function tratarLigacao(dados) {
  const lista = Array.isArray(dados) ? dados : [dados].filter(Boolean);
  for (const c of lista) {
    try {
      if (c?.isGroup || !c?.id) continue;
      const status = String(c.status || '').toLowerCase();
      const registros = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.ligacao&titulo=eq.${encodeURIComponent(c.id)}&select=id,campos,created_at&order=created_at.asc&limit=1`);
      const registro = registros?.[0];

      if (status === 'offer' || status === 'ringing') {
        if (registro) continue; // offer e ringing chegam os dois (se já encerrou, também não reabre)
        const { phone, lid } = await telefoneDaLigacao(c);
        if (!phone) console.log('[CRM WEBHOOK] ligação de número oculto — campos do evento:', Object.keys(c).join(','));
        const quando = c.date ? new Date(typeof c.date === 'number' && c.date < 1e11 ? c.date * 1000 : c.date) : new Date();
        const em = Number.isFinite(quando.getTime()) ? quando.toISOString() : new Date().toISOString();
        await rest('robozinho_knowledge', {
          method: 'POST', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'ligacao', titulo: String(c.id), conteudo: '', status: 'approved',
            campos: { phone, lid, video: !!c.isVideo, status: 'tocando', em } }),
        });
        if (phone) {
          await rest('crm_messages', {
            method: 'POST', headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({
              company_id: COMPANY_ID, phone, direction: 'incoming', channel: 'WhatsApp', content_type: 'call',
              text: TEXTO_LIGACAO(!!c.isVideo), whatsapp_message_id: `call-${c.id}`, sender_name: '', created_at: em,
            }),
          }).catch((err) => console.warn('[CRM WEBHOOK] ligação → conversa:', err?.message || err));
        }
        console.log(`[CRM WEBHOOK] ligação recebida ${phone ? `phone=***${phone.slice(-4)}` : '(número oculto)'}`);
        // Push: avisa no celular/PC mesmo com o CRM fechado (mesma tag do aviso do CRM aberto: não duplica).
        let nome = '';
        if (phone) {
          const l = await rest(`leads?company_id=eq.${COMPANY_ID}&phone=eq.${phone}&select=contact_name,full_name,whatsapp_name&limit=1`).catch(() => null);
          nome = String(l?.[0]?.contact_name || l?.[0]?.full_name || l?.[0]?.whatsapp_name || '').trim();
        }
        const { enviarPush, restricaoEtapaDoLead } = await import('./push.js');
        const restricaoEtapa = phone ? await restricaoEtapaDoLead({ phone }).catch(() => null) : null;
        await enviarPush({ titulo: '📞 Ligação recebida no WhatsApp', corpo: nome || (phone ? `+${phone}` : 'Ligação de contato desconhecido'),
          tag: `ligacao-${c.id}`, phone, tipo: 'ligacao', restricaoEtapa });
      } else if (FIM.has(status)) {
        // "reject" que chega junto com o início da ligação NÃO é o fim: é o aparelho conectado (a Evolution)
        // recusando a chamada nele mesmo, enquanto o celular continua tocando. Desde o ajuste do toque rápido
        // ele fechava o cartão na hora e o CRM só mostrava a ligação perdida. Só vale como fim se a ligação
        // já estava tocando há alguns segundos (aí foi alguém recusando de verdade).
        if (status === 'reject') {
          // Conta da hora em que o CRM registrou o "tocando" (o aviso do WhatsApp às vezes chega atrasado)
          const inicio = registro?.created_at ? Date.parse(registro.created_at) : NaN;
          if (!registro || !Number.isFinite(inicio) || Date.now() - inicio < 5000) continue;
        }
        // Parou de tocar: o cartão some. O texto continua "Ligação recebida".
        // Toque rápido: "tocando" e "parou" chegam juntos e o "parou" podia chegar antes do registro existir
        // (ou fechar só uma das cópias) -- o cartão ficava aberto contando. Agora fecha TODAS as cópias
        // da ligação e, se ainda não existir nenhuma, grava uma já encerrada (o CRM fecha o cartão por ela).
        const fimEm = new Date().toISOString();
        const fim = { status: 'encerrada', resultado: status, atendida: status === 'accept', fimEm };
        if (registro) {
          const todas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.ligacao&titulo=eq.${encodeURIComponent(c.id)}&select=id,campos`).catch(() => [registro]);
          for (const r of (todas || [registro])) {
            if (r.campos?.status === 'encerrada') continue;
            await rest(`robozinho_knowledge?id=eq.${r.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify({ campos: { ...r.campos, ...fim }, updated_at: fimEm }) }).catch(() => null);
          }
        } else {
          const { phone, lid } = await telefoneDaLigacao(c).catch(() => ({ phone: '', lid: '' }));
          await rest('robozinho_knowledge', {
            method: 'POST', headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'ligacao', titulo: String(c.id), conteudo: '', status: 'approved',
              campos: { phone, lid, video: !!c.isVideo, em: fimEm, ...fim } }),
          }).catch(() => null);
        }
        await rest(`crm_messages?whatsapp_message_id=eq.${encodeURIComponent(`call-${c.id}`)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ delivery_status: 'call_ended' }) }).catch(() => null);
      }
    } catch (err) {
      console.warn('[CRM WEBHOOK] ligação:', err?.message || err);
    }
  }
}
