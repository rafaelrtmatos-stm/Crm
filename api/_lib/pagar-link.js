// Link de pagamento PIX (página pública /pagar/:token) — lado do servidor.
//
// Rota: POST /api/ai?rota=pagar-link   (hospedada em api/ai.js só pra respeitar o limite de 12 Serverless
// Functions do plano Hobby da Vercel; a rota é PÚBLICA — o cliente não está logado)
//   { acao: "registrar", token, opcaoId }      -> { pendenteId, expiraEm }
//        cria a pendência em pix_pendentes (valor vem SEMPRE da opção salva no link, nunca do navegador)
//   { acao: "checar", token, pendenteId }      -> { pago: true | false }
//        confere a pendência (mesmo mecanismo do card de PIX: e-mail do Nubank) e, se pagou, dá a baixa
//        na nota UMA única vez e avisa o cliente por WhatsApp.
//
// Também hospeda (mesma Serverless Function, sempre via api/ai.js):
//   ?rota=pix-aviso       "campainha" do Google Apps Script quando chega e-mail novo do Nubank (header x-pix-secret,
//                         variável PIX_WEBHOOK_SECRET) -> confere os links com pendência aberta e dá a baixa
//   ?rota=verificar-notas CRM (x-user-id): confere os links ativos de uma nota ou de todas as notas abertas
// A pendência de cada escolha de valor vale até o vencimento do link (não mais 30 min).
//
// Segurança: o token (32 hex aleatórios) é o segredo do link; só devolvemos { pago }. Nenhuma credencial
// no código (usa as mesmas variáveis de ambiente do restante do projeto).

import { timingSafeEqual } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { APP_BASE_URL, SUPABASE_URL, supabaseHeaders } from './whatsapp-config.js';
import { verificarPendencia } from './pix-email.js';
import { exigirUsuarioAutorizado } from './auth.js';
import { gerarCupomUrl } from './cupom/gerar.js';

const TOKEN_RE = /^[0-9a-f]{32}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTERVALO_MINIMO_MS = 4000; // evita martelar o Gmail se alguém chamar a rota em loop
const ultimaChecagem = new Map();
const PRAZO_CONFERENCIA_MS = 5500; // a função da Vercel Hobby tem 10 s; não inicia nova leitura do Gmail depois disso
const INTERVALO_MINIMO_CRM_MS = 10000;
// Janela do PIX do link: o link na conversa continua valendo o prazo dele (~24 h), mas o valor escolhido
// só fica "esperando pagamento" enquanto o cliente está com a página aberta + 3 min depois que ele sai
// (tempo de pagar no app do banco e o e-mail do Nubank chegar). Cada consulta da página renova os 3 min.
// Menos tempo esperando = menos chance de um PIX de outra pessoa, do mesmo valor, ser casado com o link.
const JANELA_LINK_MS = 3 * 60 * 1000;
// Cliente voltou para a página até 30 min depois de a janela fechar: reabre a MESMA pendência (mesmo início),
// para achar o e-mail de quem pagou e só voltou depois para ver a confirmação.
const REABRIR_ATE_MS = 30 * 60 * 1000;
const fimDaJanela = (link) => new Date(Math.min(Date.now() + JANELA_LINK_MS, new Date(link.expira_em).getTime())).toISOString(); // conferência pedida pelo CRM: no máximo 1 a cada 10 s por nota
const ultimaConferenciaCrm = new Map();
let conferindoAgora = false;

async function rest(path, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: supabaseHeaders(init.headers || {}) });
  const corpo = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, corpo };
}

const fmtBRL = (v) => `R$ ${v.toFixed(2).replace('.', ',')}`;
const round2 = (n) => Math.round(n * 100) / 100;

async function carregarLink(token) {
  const r = await rest(`pagamento_links?token=eq.${token}&select=*&limit=1`);
  if (!r.ok || !Array.isArray(r.corpo)) throw new Error(`falha ao ler link (${r.status})`);
  return r.corpo[0] || null;
}

async function carregarPendencia(id) {
  const r = await rest(`pix_pendentes?id=eq.${id}&select=*&limit=1`);
  if (!r.ok || !Array.isArray(r.corpo)) throw new Error(`falha ao ler pendência (${r.status})`);
  return r.corpo[0] || null;
}

/**
 * Desconto Pix: reduz o desconto pedido ao que a nota ainda deve (nunca negativo e nunca maior que o saldo menos o
 * valor pago), em centavos. Espelha limitarDescontoAoSaldo de src/lib/descontoPix.ts.
 */
function limitarDescontoAoSaldo(valorPagoCentavos, descontoCentavos, restanteCentavos) {
  const desc = Math.max(0, Math.round(Number(descontoCentavos)) || 0);
  const maxPermitido = Math.max(0, Math.round(restanteCentavos) - Math.round(valorPagoCentavos));
  return Math.min(desc, maxPermitido);
}

/**
 * Soma o PIX recebido na nota (down_payment/received_value/payments/status), com trava otimista.
 * `desconto` ({ centavos, tipo, valor }, opcional): desconto concedido NESTA cobrança. O valor cobrado no Pix (`valor`) já é o
 * valor final; para a nota continuar coerente o desconto abate o total da nota (e soma em discount_value), assim o saldo
 * quita de verdade. O lançamento em `payments` guarda valor original, desconto e valor final (histórico preservado) e o
 * total/ desconto anteriores ficam reconstituíveis (total original = total + soma dos descontos Pix).
 */
async function aplicarBaixaNaNota(link, valor, pagador = null, desconto = null) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const g = await rest(`vendas?id=eq.${encodeURIComponent(link.sale_id)}&select=total,down_payment,discount_value,payments,status,customer_name,customer_phone,items,seller_name,scheduled_for&limit=1`);
    if (!g.ok || !Array.isArray(g.corpo) || !g.corpo[0]) throw new Error('nota não encontrada para a baixa');
    const venda = g.corpo[0];
    if (venda.status === 'canceled') return { restante: null };
    const pagoAntes = venda.down_payment == null ? null : Number(venda.down_payment) || 0;
    const totalAntes = Number(venda.total);
    let descCent = 0;
    if (desconto && desconto.centavos > 0) {
      const restanteAntesCent = Math.max(0, Math.round(totalAntes * 100) - Math.round((pagoAntes || 0) * 100));
      descCent = limitarDescontoAoSaldo(Math.round(valor * 100), desconto.centavos, restanteAntesCent);
      if (descCent !== desconto.centavos) console.warn(`[pagar-link] desconto Pix reduzido de ${desconto.centavos} para ${descCent} centavos (saldo atual da nota ${restanteAntesCent}).`);
    }
    const desc = round2(descCent / 100);
    const novoTotal = round2(totalAntes - desc);
    const novoPago = round2((pagoAntes || 0) + valor);
    const restante = Math.max(0, round2(novoTotal - novoPago));
    const lancamento = {
      method: 'pix', value: valor, date: new Date().toISOString(),
      ...(pagador ? { payerName: pagador } : {}),
      ...(desc > 0 ? {
        originalValue: round2(valor + desc), discount: desc,
        ...(desconto?.tipo ? { discountType: desconto.tipo } : {}),
        ...(desconto?.valor != null && Number.isFinite(Number(desconto.valor)) ? { discountInput: Number(desconto.valor) } : {}),
        ...(restante <= 0.009 ? { settlement: true } : {}),
      } : {}),
    };
    const pagamentos = [...(Array.isArray(venda.payments) ? venda.payments : []), lancamento];
    const filtroVersao = (pagoAntes == null ? 'down_payment=is.null' : `down_payment=eq.${pagoAntes}`) + (desc > 0 ? `&total=eq.${totalAntes}` : '');
    const u = await rest(`vendas?id=eq.${encodeURIComponent(link.sale_id)}&${filtroVersao}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        down_payment: novoPago,
        received_value: novoPago,
        payments: pagamentos,
        ...(desc > 0 ? { total: novoTotal, discount_value: round2((Number(venda.discount_value) || 0) + desc) } : {}),
        status: restante <= 0.009 ? 'completed' : 'pending',
        updated_at: new Date().toISOString(),
      }),
    });
    if (u.ok && Array.isArray(u.corpo) && u.corpo.length > 0) return { restante, pago: novoPago, total: novoTotal, desconto: desc, valorOriginal: round2(valor + desc), clienteNome: String(venda.customer_name || '').trim(), telefone: venda.customer_phone || null, itens: Array.isArray(venda.items) ? venda.items : [], pagamentos, atendente: venda.seller_name || null, entrega: venda.scheduled_for || null };
    // Alguém alterou a nota entre a leitura e a gravação: relê e tenta de novo.
  }
  throw new Error('não foi possível atualizar a nota (conflito)');
}

const ROTULO_PAGAMENTO = {
  pix: 'PIX', dinheiro: 'Dinheiro', cartao_debito: 'Cartão de Débito', cartao_credito: 'Cartão de Crédito',
  transferencia: 'Transferência', boleto: 'Boleto', crediario: 'Crediário',
};

/** "cleiton gama cardoso" -> "Cleiton" (primeiro nome com inicial maiúscula). */
function primeiroNome(nome) {
  const p = String(nome || '').trim().split(/\s+/)[0] || '';
  if (!p) return 'Cliente';
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

/** ISO -> "hh:mm" no horário de Brasília; se não for hoje, "dd/mm hh:mm". Vazio se não houver data válida. */
function fmtHoraPagamento(iso) {
  if (iso == null || iso === '') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const fmt = (data, o) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', ...o }).format(data);
  const hora = fmt(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const diaCompleto = { day: '2-digit', month: '2-digit', year: 'numeric' };
  if (fmt(d, diaCompleto) === fmt(new Date(), diaCompleto)) return hora;
  return `${fmt(d, { day: '2-digit', month: '2-digit' })} ${hora}`;
}

function montarMensagemPagamento({ nome, valor, pedido, itens, total, pagamentos, pago }) {
  const lista = (Array.isArray(pagamentos) ? pagamentos : [])
    .filter((x) => Number(x?.value) > 0)
    .map((x) => ({ metodo: String(x.method || 'pix'), valor: Number(x.value), data: x.date, desconto: Number(x.discount) > 0 ? Number(x.discount) : 0, original: Number(x.originalValue) || 0 }));
  // O que a nota realmente recebeu (down_payment) manda; a soma da lista só vale quando esse valor não veio.
  const somaLista = round2(lista.reduce((a, x) => a + x.valor, 0));
  const totalPago = pago != null && Number.isFinite(Number(pago)) ? round2(Number(pago)) : somaLista;
  const falta = Math.max(0, round2(Number(total) - totalPago));
  const linhas = ['✅ Pagamento confirmado!', '', `Olá, ${primeiroNome(nome)}! Recebemos seu PIX de ${fmtBRL(valor)}`, ''];
  if (pedido) linhas.push(`Pedido #${String(pedido).slice(-6).toUpperCase()}`);
  const its = (Array.isArray(itens) ? itens : []).filter((i) => i && i.name);
  for (const i of its) {
    const qtd = Number(i.quantity) || 1;
    linhas.push(`* ${qtd}x ${i.name} (${fmtBRL((Number(i.price) || 0) * qtd)})`);
  }
  linhas.push('', `💰 Total do pedido: ${fmtBRL(Number(total))}`);
  for (const x of lista) {
    const hora = fmtHoraPagamento(x.data);
    linhas.push(`💵 ${ROTULO_PAGAMENTO[x.metodo] || x.metodo}${hora ? ` (${hora})` : ''}: ${fmtBRL(x.valor)}`);
    if (x.desconto > 0) linhas.push(`🏷️ Desconto Pix: -${fmtBRL(x.desconto)}${x.original > 0 ? ` (valor original ${fmtBRL(x.original)})` : ''}`);
  }
  linhas.push(`✅ Total pago: ${fmtBRL(totalPago)}`);
  linhas.push(falta > 0.009 ? `🔴 Falta pagar: ${fmtBRL(falta)}` : '🟢 Pedido quitado!');
  linhas.push('', 'Obrigado pela preferência! Equipe Rafa Arts Graphics agradece.');
  return linhas.join('\n');
}

async function avisarCliente(link, valor, restante, resultado) {
  try {
    const telefone = link.cliente_phone || resultado?.telefone;
    if (!APP_BASE_URL || !telefone || !link.criado_por) return;
    // Nome completo: vem da própria nota (o link guarda só o nome abreviado, que é o que a página pública mostra).
    let nomeCompleto = resultado?.clienteNome || '';
    if (!nomeCompleto) {
      try {
        const n = await rest(`vendas?id=eq.${encodeURIComponent(link.sale_id)}&select=customer_name&limit=1`);
        if (n.ok && Array.isArray(n.corpo) && n.corpo[0]?.customer_name) nomeCompleto = String(n.corpo[0].customer_name).trim();
      } catch { /* usa o nome do link */ }
    }
    // Cupom em imagem (texto vira só a legenda). Se a imagem falhar, cai no texto completo de sempre.
    if (resultado?.total > 0 && Array.isArray(resultado?.pagamentos)) {
      const nomeCliente = nomeCompleto || link.cliente_nome || 'Cliente';
      const cupomUrl = await gerarCupomUrl({
        pedido: link.sale_id, valorRecebido: valor, forma: 'pix', quando: new Date().toISOString(),
        cliente: nomeCliente, atendente: resultado.atendente, itens: resultado.itens, total: resultado.total,
        pagamentos: resultado.pagamentos, pago: resultado.pago, entrega: resultado.entrega, telefone,
      });
      if (cupomUrl) {
        const quitado = !(Number(resultado.restante) > 0.009);
        const legenda = `✅ Pagamento confirmado, ${primeiroNome(nomeCliente)}! Recebemos ${fmtBRL(valor)}.${quitado ? ' Pedido quitado.' : ''}\nSegue seu comprovante. Obrigado pela preferência!`;
        const r = await fetch(`${APP_BASE_URL}/api/whatsapp-send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': String(link.criado_por) },
          body: JSON.stringify({ phone: telefone, mediaUrl: cupomUrl, mediaType: 'image', mimeType: 'image/png', fileName: 'comprovante.png', text: legenda, senderName: 'Sistema' }),
        });
        if (r.ok) return;
        console.warn('[pagar-link] envio do cupom falhou, mandando em texto:', r.status);
      }
    }
    const texto = (resultado?.total > 0 && Array.isArray(resultado?.pagamentos))
      ? montarMensagemPagamento({ nome: nomeCompleto || link.cliente_nome || 'Cliente', valor, pedido: link.sale_id, itens: resultado.itens, total: resultado.total, pagamentos: resultado.pagamentos, pago: resultado.pago })
      : [
        '✅ *Pagamento PIX confirmado*',
        `Cliente: ${nomeCompleto || link.cliente_nome || 'Cliente'}`,
        `Valor: ${fmtBRL(valor)}`,
        `Referente a: ${link.resumo || 'Pedido'}`,
        `Nota #${String(link.sale_id).slice(-6).toUpperCase()}`,
        restante != null && restante > 0.009 ? `Restante: ${fmtBRL(restante)}` : 'Nota quitada. Obrigado!',
      ].join('\n');
    await fetch(`${APP_BASE_URL}/api/whatsapp-send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-id': String(link.criado_por) },
      body: JSON.stringify({ phone: telefone, text: texto, senderName: 'Sistema' }),
    });
  } catch (err) {
    console.warn('[pagar-link] aviso por WhatsApp falhou:', err?.message || err);
  }
}

/**
 * Notificação interna "pagamento recebido" (tabela crm_payment_notifications): UMA por pagamento confirmado.
 * pendente_id é UNIQUE e o insert usa ignore-duplicates, então o mesmo evento repetido pelo provedor/e-mail não gera
 * segunda notificação; dois pagamentos diferentes (duas pendências) geram duas. Nunca lança: qualquer falha (inclusive a
 * tabela ainda não existir) só vai para o log e NÃO atrapalha a baixa nem o aviso ao cliente.
 */
async function registrarNotificacaoPagamento(link, pendencia, valor, resultado) {
  try {
    if (!pendencia?.id || !UUID_RE.test(String(pendencia.id))) return;
    const restante = Math.max(0, round2(Number(resultado.restante) || 0));
    const quitou = restante <= 0.009;
    const r = await rest('crm_payment_notifications?on_conflict=pendente_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({
        company_id: link.company_id,
        sale_id: String(link.sale_id),
        link_id: link.id,
        pendente_id: pendencia.id,
        cliente_nome: resultado.clienteNome || link.cliente_nome || null,
        valor_centavos: Math.round(valor * 100),
        total_centavos: Number.isFinite(resultado.total) ? Math.round(resultado.total * 100) : null,
        restante_centavos: Math.round(restante * 100),
        tipo: quitou ? 'pagamento' : 'entrada',
      }),
    });
    if (!r.ok) console.warn(`[pagar-link] notificação de pagamento não registrada (${r.status}):`, JSON.stringify(r.corpo)?.slice(0, 200));
  } catch (err) {
    console.warn('[pagar-link] notificação de pagamento falhou:', err?.message || err);
  }
}

/** Dá a baixa uma única vez: o PATCH condicional em baixa_em IS NULL só vence para UMA chamada. */
async function darBaixa(link, pendencia) {
  const valor = round2(pendencia.valor_centavos / 100);
  const opcao = (Array.isArray(link.opcoes) ? link.opcoes : []).find((o) => o.valor_centavos === pendencia.valor_centavos);
  const agora = new Date().toISOString();
  const claim = await rest(`pagamento_links?id=eq.${link.id}&baixa_em=is.null`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ status: 'pago', pago_em: agora, valor_pago_centavos: pendencia.valor_centavos, opcao_escolhida: opcao?.id || null, baixa_em: agora }),
  });
  if (!claim.ok) throw new Error(`falha ao marcar link como pago (${claim.status})`);
  if (!Array.isArray(claim.corpo) || claim.corpo.length === 0) return false; // outra chamada já deu a baixa
  let resultado;
  try {
    // O desconto vem da opção salva no link (definida pelo operador), nunca do navegador do cliente.
    const desconto = opcao && opcao.desconto_centavos > 0 ? { centavos: Number(opcao.desconto_centavos), tipo: opcao.desconto_tipo || null, valor: opcao.desconto_valor ?? null } : null;
    resultado = await aplicarBaixaNaNota(link, valor, null, desconto);
  } catch (err) {
    // A nota NÃO foi atualizada: devolve o link ao estado "ativo" para a próxima conferência tentar de novo
    // (sem isso o link ficaria marcado como pago e a nota pendente para sempre).
    await rest(`pagamento_links?id=eq.${link.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'ativo', pago_em: null, valor_pago_centavos: null, opcao_escolhida: null, baixa_em: null }),
    }).catch(() => {});
    throw err;
  }
  if (resultado.restante == null) {
    // Nota cancelada: o PIX entrou, mas não há o que baixar. Fica no log para conferência manual; não avisa o cliente.
    console.warn(`[pagar-link] PIX de ${fmtBRL(valor)} recebido em nota cancelada (link ${link.id}); sem baixa nem aviso.`);
    return true;
  }
  // Aviso interno (som + notificação clicável no CRM). Await curto e sem lançar: não adia nem derruba o aviso ao cliente.
  await registrarNotificacaoPagamento(link, pendencia, valor, resultado);
  waitUntil(avisarCliente(link, valor, resultado.restante, resultado));
  return true;
}

/**
 * Confere os links ativos SEM depender da página do cliente aberta.
 *  - pendência já paga mas nota ainda sem baixa (falha anterior): só dá a baixa;
 *  - pendência em aberto: roda verificarPendencia (e-mail do Nubank, mesma regra de casamento exato de valor).
 * Faz poucas leituras: parte dos links ativos e só vai ao Gmail se houver pendência aberta.
 * `saleId` restringe a uma nota. Devolve { verificados, pagos, baixadas: [sale_id], completo }.
 */
async function conferirLinksAbertos({ saleId = null, prazoMs = PRAZO_CONFERENCIA_MS } = {}) {
  const inicio = Date.now();
  const vazio = { verificados: 0, pagos: 0, baixadas: [], completo: true };
  if (conferindoAgora) return { ...vazio, completo: false }; // já há uma conferência nesta instância
  conferindoAgora = true;
  try {
    const agoraIso = encodeURIComponent(new Date().toISOString());
    const filtroNota = saleId ? `&sale_id=eq.${encodeURIComponent(saleId)}` : '';
    const l = await rest(`pagamento_links?status=eq.ativo&baixa_em=is.null&expira_em=gt.${agoraIso}${filtroNota}&select=*&limit=50`);
    if (!l.ok || !Array.isArray(l.corpo)) throw new Error(`falha ao listar links (${l.status})`);
    const links = l.corpo.filter((k) => TOKEN_RE.test(String(k.token || '')));
    if (links.length === 0) return vazio;

    const chaves = links.map((k) => `"link:${k.token}"`).join(',');
    const p = await rest(`pix_pendentes?sale_id=in.(${encodeURIComponent(chaves)})&status=in.(pendente,pago)&select=id,sale_id,valor_centavos,status,expira_em,criado_em&order=criado_em.desc`);
    if (!p.ok || !Array.isArray(p.corpo)) throw new Error(`falha ao listar pendências (${p.status})`);
    const porToken = new Map();
    for (const pend of p.corpo) {
      const t = String(pend.sale_id).slice(5);
      if (!porToken.has(t)) porToken.set(t, []);
      porToken.get(t).push(pend);
    }

    const resultado = { ...vazio };
    for (const link of links) {
      const lista = porToken.get(link.token) || [];
      const paga = lista.find((x) => x.status === 'pago');
      const aberta = lista.find((x) => x.status === 'pendente' && new Date(x.expira_em).getTime() > Date.now());
      const alvo = paga || aberta;
      if (!alvo) continue; // ninguém escolheu valor neste link: nada a conferir (e nada de Gmail)
      if (!paga) {
        if (Date.now() - inicio > prazoMs) { resultado.completo = false; break; }
        const ultima = ultimaChecagem.get(alvo.id) || 0;
        if (Date.now() - ultima < INTERVALO_MINIMO_MS) { resultado.completo = false; continue; }
        ultimaChecagem.set(alvo.id, Date.now());
        if (ultimaChecagem.size > 500) ultimaChecagem.clear();
        resultado.verificados++;
        let confirmou = false;
        try { confirmou = await verificarPendencia(alvo.id); } catch (err) { console.error('[pagar-link] conferência falhou:', err?.message || err); resultado.completo = false; }
        if (!confirmou) continue;
      }
      const atual = await carregarPendencia(alvo.id);
      const baixou = await darBaixa(link, atual || alvo);
      if (baixou) { resultado.pagos++; resultado.baixadas.push(link.sale_id); }
    }
    return resultado;
  } finally {
    conferindoAgora = false;
  }
}

/**
 * Cupom de pagamento a pedido do navegador (PIX do QR Code confirmado com o CRM aberto: quem dá a baixa
 * é o navegador, que antes mandava só o texto). Lê a nota já com a baixa e manda o mesmo cupom em imagem
 * do link. POST /api/ai?rota=cupom-pagamento { orderId, valor, phone } (usuário logado em x-user-id).
 */
export async function handleCupomPagamento(req, res, userId) {
  const { orderId, valor, phone } = req.body || {};
  const v = Number(valor);
  if (!orderId || !(v > 0)) { res.status(400).json({ error: 'Dados incompletos.' }); return; }
  const r = await rest(`vendas?id=eq.${encodeURIComponent(orderId)}&select=total,down_payment,payments,status,customer_name,customer_phone,items,seller_name,scheduled_for&limit=1`);
  const venda = r.ok && Array.isArray(r.corpo) ? r.corpo[0] : null;
  if (!venda || venda.status === 'canceled') { res.status(404).json({ error: 'Nota não encontrada.' }); return; }
  const total = round2(Number(venda.total) || 0);
  const pago = round2(Number(venda.down_payment) || 0);
  const telefone = phone || venda.customer_phone;
  if (!telefone || !(total > 0)) { res.status(400).json({ error: 'Nota sem telefone ou total.' }); return; }
  const nomeCliente = String(venda.customer_name || '').trim() || 'Cliente';
  const cupomUrl = await gerarCupomUrl({
    pedido: orderId, valorRecebido: v, forma: 'pix', quando: new Date().toISOString(),
    cliente: nomeCliente, atendente: venda.seller_name || null, itens: Array.isArray(venda.items) ? venda.items : [], total,
    pagamentos: Array.isArray(venda.payments) ? venda.payments : [], pago, entrega: venda.scheduled_for || null, telefone,
  });
  if (!cupomUrl) { res.status(502).json({ error: 'Não foi possível gerar o cupom.' }); return; }
  const quitado = !(total - pago > 0.009);
  const legenda = `✅ Pagamento confirmado, ${primeiroNome(nomeCliente)}! Recebemos ${fmtBRL(v)}.${quitado ? ' Pedido quitado.' : ''}\nSegue seu comprovante. Obrigado pela preferência!`;
  const envio = await fetch(`${APP_BASE_URL}/api/whatsapp-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-id': String(userId || '') },
    body: JSON.stringify({ phone: telefone, mediaUrl: cupomUrl, mediaType: 'image', mimeType: 'image/png', fileName: 'comprovante.png', text: legenda, senderName: 'Sistema' }),
  });
  if (!envio.ok) { res.status(502).json({ error: 'Envio do cupom falhou.' }); return; }
  res.status(200).json({ ok: true });
}

let conferindoCardAgora = false;

function resumoDosItens(itens) {
  const nomes = (Array.isArray(itens) ? itens : []).filter((i) => i && i.name).map((i) => String(i.name));
  return nomes.length ? [...new Set(nomes)].join(', ') : 'Pedido';
}

/** Dá a baixa de um PIX do card (nota existente) uma única vez. `baixa_em` é a trava compartilhada com o navegador. */
async function darBaixaCard(pend) {
  const agora = new Date().toISOString();
  const claim = await rest(`pix_pendentes?id=eq.${pend.id}&baixa_em=is.null`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ baixa_em: agora }),
  });
  if (!claim.ok) throw new Error(`falha ao reivindicar baixa (${claim.status})`);
  if (!Array.isArray(claim.corpo) || claim.corpo.length === 0) return false; // navegador ou outra chamada já deu a baixa
  const valor = round2(pend.valor_centavos / 100);
  let resultado;
  try {
    const desconto = Number(pend.desconto_centavos) > 0 ? { centavos: Number(pend.desconto_centavos), tipo: pend.desconto_tipo || null, valor: pend.desconto_valor ?? null } : null;
    resultado = await aplicarBaixaNaNota({ sale_id: pend.sale_id }, valor, pend.pagador_nome || null, desconto);
  } catch (err) {
    await rest(`pix_pendentes?id=eq.${pend.id}`, { method: 'PATCH', body: JSON.stringify({ baixa_em: null }) }).catch(() => {});
    throw err;
  }
  if (resultado.restante == null) {
    console.warn(`[pix-card] PIX de ${fmtBRL(valor)} recebido em nota cancelada (pendência ${pend.id}); sem baixa nem aviso.`);
    return true;
  }
  const ctx = { company_id: pend.company_id, id: null, sale_id: pend.sale_id, cliente_nome: resultado.clienteNome, criado_por: pend.criado_por, resumo: resumoDosItens(resultado.itens) };
  await registrarNotificacaoPagamento(ctx, pend, valor, resultado);
  waitUntil(avisarCliente(ctx, valor, resultado.restante, resultado));
  return true;
}

/** Confere PIX abertos pelo card (notas existentes) SEM depender do navegador aberto. */
async function conferirPendenciasCard({ prazoMs = PRAZO_CONFERENCIA_MS } = {}) {
  const inicio = Date.now();
  const vazio = { verificados: 0, pagos: 0, completo: true };
  if (conferindoCardAgora) return { ...vazio, completo: false };
  conferindoCardAgora = true;
  try {
    const agoraIso = encodeURIComponent(new Date().toISOString());
    const r = await rest(`pix_pendentes?sale_id=not.is.null&sale_id=not.like.link:*&baixa_em=is.null&or=(status.eq.pago,and(status.eq.pendente,expira_em.gt.${agoraIso}))&select=*&order=criado_em.asc&limit=30`);
    if (!r.ok || !Array.isArray(r.corpo)) throw new Error(`falha ao listar pendências do card (${r.status})`);
    const resultado = { ...vazio };
    for (const pend of r.corpo) {
      if (pend.status !== 'pago') {
        if (Date.now() - inicio > prazoMs) { resultado.completo = false; break; }
        const ultima = ultimaChecagem.get(pend.id) || 0;
        if (Date.now() - ultima < INTERVALO_MINIMO_MS) { resultado.completo = false; continue; }
        ultimaChecagem.set(pend.id, Date.now());
        resultado.verificados++;
        let confirmou = false;
        try { confirmou = await verificarPendencia(pend.id); } catch (err) { console.error('[pix-card] conferência falhou:', err?.message || err); resultado.completo = false; }
        if (!confirmou) continue;
      }
      const atual = await carregarPendencia(pend.id);
      if (!atual || atual.baixa_em) continue;
      try {
        if (await darBaixaCard(atual)) resultado.pagos++;
      } catch (err) {
        console.error('[pix-card] baixa falhou:', err?.message || err);
        resultado.completo = false;
      }
    }
    return resultado;
  } finally {
    conferindoCardAgora = false;
  }
}

/**
 * Relógio do servidor (pg_cron, a cada minuto, junto das mensagens agendadas): confere os PIX abertos
 * (links e card) sem depender da "campainha" do Google Apps Script nem do CRM/página aberta.
 * Só vai ao Gmail se houver pendência aberta; pendências com mais de 2 h (link esquecido) só a cada 5 min.
 */
export async function conferirPagamentosRelogio() {
  try {
    const agoraIso = encodeURIComponent(new Date().toISOString());
    const r = await rest(`pix_pendentes?status=eq.pendente&baixa_em=is.null&expira_em=gt.${agoraIso}&select=criado_em&order=criado_em.desc&limit=1`);
    const pagasSemBaixa = await rest(`pix_pendentes?status=eq.pago&baixa_em=is.null&sale_id=not.is.null&pago_em=gt.${encodeURIComponent(new Date(Date.now() - 86400000).toISOString())}&select=id&limit=1`);
    const maisNova = r.ok && Array.isArray(r.corpo) ? r.corpo[0] : null;
    const temPagaSemBaixa = pagasSemBaixa.ok && Array.isArray(pagasSemBaixa.corpo) && pagasSemBaixa.corpo.length > 0;
    if (!maisNova && !temPagaSemBaixa) return { conferiu: false };
    const recente = maisNova && Date.now() - new Date(maisNova.criado_em).getTime() < 2 * 3600000;
    if (!recente && !temPagaSemBaixa && new Date().getMinutes() % 5 !== 0) return { conferiu: false };
    const l = await conferirLinksAbertos({ prazoMs: 3000 });
    const c = await conferirPendenciasCard({ prazoMs: 1500 });
    if (l.pagos + c.pagos > 0) console.log(`[pix-relogio] ${l.pagos + c.pagos} pagamento(s) confirmado(s)`);
    return { conferiu: true, pagos: l.pagos + c.pagos };
  } catch (err) {
    console.error('[pix-relogio]', err?.message || err);
    return { conferiu: false };
  }
}

/**
 * POST /api/ai?rota=pix-aviso — "campainha" chamada pelo Google Apps Script quando chega e-mail novo do Nubank.
 * Não recebe nem confia em nenhum conteúdo do e-mail: só dispara a conferência normal (que lê o Gmail e
 * valida remetente/DKIM). Protegida por segredo compartilhado (variável PIX_WEBHOOK_SECRET, header x-pix-secret).
 * Resposta: { ok, resolvido } — resolvido=false pede que o script toque de novo no próximo ciclo.
 */
export async function handlePixAviso(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const segredo = process.env.PIX_WEBHOOK_SECRET;
  if (!segredo) { res.status(503).json({ ok: false, resolvido: false }); return; }
  const recebido = Buffer.from(String(req.headers['x-pix-secret'] || ''));
  const esperado = Buffer.from(segredo);
  if (recebido.length !== esperado.length || !timingSafeEqual(recebido, esperado)) { res.status(401).json({ ok: false, resolvido: false }); return; }
  try {
    const r = await conferirLinksAbertos();
    const c = await conferirPendenciasCard();
    res.status(200).json({ ok: true, resolvido: r.completo && c.completo, pagos: r.pagos + c.pagos });
  } catch (err) {
    console.error('[pix-aviso]', err?.message || err);
    res.status(200).json({ ok: false, resolvido: false });
  }
}

/**
 * POST /api/ai?rota=verificar-notas — chamada pelo CRM (x-user-id): confere os links ativos de uma nota
 * (body { saleId }) ou de todas as notas abertas (sem saleId). Respeita um intervalo mínimo para não martelar o Gmail.
 * Resposta: { ok, pagos, baixadas: [sale_id], recente? }
 */
export async function handleVerificarNotas(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!(await exigirUsuarioAutorizado(req, res))) return;
  const saleId = String(req.body?.saleId || '').trim() || null;
  const chave = saleId || '*';
  if (Date.now() - (ultimaConferenciaCrm.get(chave) || 0) < INTERVALO_MINIMO_CRM_MS) {
    res.status(200).json({ ok: true, pagos: 0, baixadas: [], recente: true });
    return;
  }
  ultimaConferenciaCrm.set(chave, Date.now());
  if (ultimaConferenciaCrm.size > 200) ultimaConferenciaCrm.clear();
  try {
    const r = await conferirLinksAbertos({ saleId });
    res.status(200).json({ ok: true, pagos: r.pagos, baixadas: r.baixadas });
  } catch (err) {
    console.error('[verificar-notas]', err?.message || err);
    res.status(200).json({ ok: false, pagos: 0, baixadas: [] });
  }
}

export async function handlePagarLink(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const acao = String(req.body?.acao || '');
  const token = String(req.body?.token || '').trim();
  if (!TOKEN_RE.test(token)) { res.status(400).json({ erro: 'Link inválido.' }); return; }

  try {
    const link = await carregarLink(token);
    if (!link) { res.status(404).json({ erro: 'Link não encontrado.' }); return; }

    if (acao === 'registrar') {
      if (link.status !== 'ativo') { res.status(409).json({ erro: 'Este link já foi pago ou cancelado.' }); return; }
      if (Date.now() >= new Date(link.expira_em).getTime()) { res.status(410).json({ erro: 'Este link expirou. Peça um novo.' }); return; }
      const opcao = (Array.isArray(link.opcoes) ? link.opcoes : []).find((o) => o.id === String(req.body?.opcaoId || ''));
      if (!opcao || !(opcao.valor_centavos > 0)) { res.status(400).json({ erro: 'Opção inválida.' }); return; }
      const descOpcao = Number(opcao.desconto_centavos) || 0;
      if (descOpcao < 0 || opcao.valor_centavos + descOpcao > Number(link.restante_centavos) || (descOpcao > 0 && opcao.valor_centavos + descOpcao !== Number(link.restante_centavos))) { res.status(400).json({ erro: 'Opção inválida.' }); return; }
      // Uma tentativa por vez: encerra pendências abertas anteriores deste mesmo link.
      await rest(`pix_pendentes?sale_id=eq.${encodeURIComponent(`link:${token}`)}&status=eq.pendente`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'expirado' }),
      });
      // Janela curta (JANELA_LINK_MS), renovada a cada consulta da página enquanto ela está aberta.
      const ins = await rest('pix_pendentes', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          company_id: link.company_id,
          sale_id: `link:${token}`,
          valor_centavos: opcao.valor_centavos,
          expira_em: fimDaJanela(link),
        }),
      });
      const nova = Array.isArray(ins.corpo) ? ins.corpo[0] : null;
      if (!ins.ok || !nova) { res.status(502).json({ erro: 'Não foi possível iniciar o pagamento agora.' }); return; }
      res.status(200).json({ pendenteId: nova.id, expiraEm: nova.expira_em });
      return;
    }

    if (acao === 'checar') {
      if (link.status === 'pago') { res.status(200).json({ pago: true }); return; }
      const pendenteId = String(req.body?.pendenteId || '').trim();
      if (!UUID_RE.test(pendenteId)) { res.status(400).json({ pago: false }); return; }
      const pend = await carregarPendencia(pendenteId);
      if (!pend || pend.sale_id !== `link:${token}`) { res.status(200).json({ pago: false }); return; }

      let pago = pend.status === 'pago';
      if (!pago) {
        const linkValido = link.status === 'ativo' && Date.now() < new Date(link.expira_em).getTime();
        const venceuEm = new Date(pend.expira_em).getTime();
        const aberta = pend.status === 'pendente' && Date.now() < venceuEm;
        const podeReabrir = !aberta && linkValido && (pend.status === 'pendente' || pend.status === 'expirado') && Date.now() - venceuEm < REABRIR_ATE_MS;
        if (!aberta && !podeReabrir) { res.status(200).json({ pago: false, expirou: true }); return; }
        if (podeReabrir) {
          // Só reabre se não houver outra tentativa aberta neste link (o cliente pode ter trocado de valor).
          const outras = await rest(`pix_pendentes?sale_id=eq.${encodeURIComponent(`link:${token}`)}&status=eq.pendente&id=neq.${pend.id}&expira_em=gt.${encodeURIComponent(new Date().toISOString())}&select=id&limit=1`);
          if (Array.isArray(outras.corpo) && outras.corpo.length) { res.status(200).json({ pago: false, expirou: true }); return; }
        }
        // Página aberta = cliente ainda pagando: (re)abre a janela por mais 3 min.
        await rest(`pix_pendentes?id=eq.${pend.id}&status=in.(pendente,expirado)`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'pendente', expira_em: fimDaJanela(link) }),
        });
        const ultima = ultimaChecagem.get(pendenteId) || 0;
        if (Date.now() - ultima < INTERVALO_MINIMO_MS) { res.status(200).json({ pago: false }); return; }
        ultimaChecagem.set(pendenteId, Date.now());
        if (ultimaChecagem.size > 500) ultimaChecagem.clear();
        pago = await verificarPendencia(pendenteId);
      }
      if (pago) {
        const atual = await carregarPendencia(pendenteId);
        await darBaixa(link, atual || pend);
      }
      res.status(200).json({ pago });
      return;
    }

    res.status(400).json({ erro: 'Ação inválida.' });
  } catch (err) {
    // Detalhes só no log do servidor; o navegador recebe apenas { pago: false } e o cliente pode tentar de novo.
    console.error('[pagar-link]', err?.message || err);
    res.status(200).json({ pago: false });
  }
}
