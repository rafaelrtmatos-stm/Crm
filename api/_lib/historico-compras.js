// Histórico de compras do cliente no PDV (tabela vendas), pra IA saber o que ele já comprou,
// o que está em produção e se tem valor em aberto. Usado pelas sugestões e pelo agente.
// O telefone no PDV é gravado formatado ("(93) 99999-9999"), então compara pelos últimos 8 dígitos.
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

const MAX_VENDAS = 6;
const digitos = (t) => String(t || '').replace(/\D/g, '');
const brl = (v) => `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`;
const dataBR = (iso) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Belem' }); };
const STATUS = { pending: 'em aberto', completed: 'concluída', cancelled: 'cancelada', canceled: 'cancelada' };

export async function historicoCompras(phone) {
  const fim8 = digitos(phone).slice(-8);
  if (fim8.length < 8) return '';
  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/vendas?company_id=eq.${COMPANY_ID}&deleted_at=is.null&customer_phone=like.*${fim8.slice(-4)}&select=customer_phone,items,total,received_value,status,etapa_servico,created_at,entregue_em&order=created_at.desc&limit=40`,
      { headers: supabaseHeaders(), signal: AbortSignal.timeout(6000) },
    );
    if (!r.ok) return '';
    const vendas = (await r.json()).filter((v) => digitos(v.customer_phone).endsWith(fim8)).slice(0, MAX_VENDAS);
    if (!vendas.length) return '';
    return vendas.map((v) => {
      const itens = (Array.isArray(v.items) ? v.items : []).slice(0, 6)
        .map((i) => `${Number(i.quantity) || 1}x ${i.name}${i.dimensions ? ` (${typeof i.dimensions === 'string' ? i.dimensions : JSON.stringify(i.dimensions)})` : ''}`).join(', ');
      const aberto = Math.max(0, Number(v.total || 0) - Number(v.received_value || 0));
      const etapa = v.etapa_servico ? `, etapa: ${String(v.etapa_servico).replace(/_/g, ' ')}` : '';
      return `- ${dataBR(v.created_at)}: ${itens || 'itens não informados'} — total ${brl(v.total)}${aberto > 0.009 ? `, falta pagar ${brl(aberto)}` : ''} (${STATUS[v.status] || v.status || 'sem status'}${etapa}${v.entregue_em ? `, entregue em ${dataBR(v.entregue_em)}` : ''})`;
    }).join('\n');
  } catch (err) {
    console.warn('[historico-compras] falhou:', err?.message || err);
    return '';
  }
}
