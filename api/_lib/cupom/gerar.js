// Cupom de pagamento (imagem PNG) enviado ao cliente quando o pagamento é confirmado.
// Modelo aprovado: fundo branco, logo no topo, faixa CMYK, "Pagamento confirmado", valor recebido,
// dados do comprovante, itens, totais, "Falta pagar"/"Pedido quitado", entrega agendada (se houver)
// e "Cupom não fiscal" no rodapé.
//
// Desenho: satori (layout tipo flexbox -> SVG com o texto já em curvas) + resvg (SVG -> PNG).
// As fontes e a logo ficam nesta pasta e são lidas pelo caminho relativo ao arquivo.
import { readFileSync } from 'node:fs';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../whatsapp-config.js';

const arquivo = (nome) => readFileSync(new URL(`./${nome}`, import.meta.url));

let recursos = null;
function carregarRecursos() {
  if (recursos) return recursos;
  recursos = {
    fontes: [
      { name: 'Inter', data: arquivo('inter-400.woff'), weight: 400, style: 'normal' },
      { name: 'Inter', data: arquivo('inter-600.woff'), weight: 600, style: 'normal' },
      { name: 'Inter', data: arquivo('inter-800.woff'), weight: 800, style: 'normal' },
      { name: 'Mono', data: arquivo('mono-400.woff'), weight: 400, style: 'normal' },
      { name: 'Mono', data: arquivo('mono-700.woff'), weight: 700, style: 'normal' },
    ],
    logo: `data:image/png;base64,${arquivo('logo.png').toString('base64')}`,
  };
  return recursos;
}

const EMPRESA = { nome: 'RAFA ARTS', destaque: 'GRAPHICS', cnpj: '28.884.125/0001-40', cidade: 'Santarém - PA', assinatura: 'Equipe Rafa Arts Graphics' };

const ROTULO = {
  pix: 'PIX', dinheiro: 'Dinheiro', cartao_debito: 'Cartão Débito', cartao_credito: 'Cartão Crédito',
  transferencia: 'Transferência', boleto: 'Boleto', crediario: 'Crediário',
};

const brl = (v) => `R$ ${(Math.round((Number(v) || 0) * 100) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
const fmt = (d, opcoes) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', ...opcoes }).format(d);
const dataHora = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${fmt(d, { day: '2-digit', month: '2-digit', year: 'numeric' })} ${fmt(d, { hour: '2-digit', minute: '2-digit' })}`; };
const diaHora = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${fmt(d, { day: '2-digit', month: '2-digit' })} ${fmt(d, { hour: '2-digit', minute: '2-digit' })}`; };
const entregaTexto = (iso) => {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
  const sem = fmt(d, { weekday: 'short' }).replace('.', '');
  return `${sem.charAt(0).toUpperCase()}${sem.slice(1)}, ${fmt(d, { day: '2-digit', month: '2-digit', year: 'numeric' })} · ${fmt(d, { hour: '2-digit', minute: '2-digit' })}`;
};
const MINUSCULAS = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
const nomeBonito = (n) => String(n || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  .map((p, i) => (i > 0 && MINUSCULAS.has(p)) ? p : p.charAt(0).toUpperCase() + p.slice(1)).join(' ');

// Mini "JSX" para o satori: h('div', estilo, ...filhos)
const h = (type, style, ...children) => {
  const filhos = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: { style: { display: 'flex', ...style }, children: filhos.length === 1 ? filhos[0] : filhos } };
};
const img = (src, style) => ({ type: 'img', props: { src, style } });

const LARGURA = 760; // px; a imagem final sai com o dobro de resolução
const MIOLO = LARGURA - 104; // largura útil (52 px de margem de cada lado)
const CHECK = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="white" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>')}`;
const MONO = { fontFamily: 'Mono', fontSize: 23 };
const tracejado = () => h('div', { borderTop: '3px dashed #cbd5e1', margin: '30px 0', width: MIOLO });
const linha = (rot, val, extra = {}) => h('div', { justifyContent: 'space-between', width: MIOLO, margin: '7px 0', gap: 20, ...MONO, ...extra },
  h('span', { color: '#111827', flexShrink: 1 }, rot),
  h('span', { fontWeight: 700, color: '#111827', flexShrink: 0, textAlign: 'right' }, val));

/**
 * dados: { pedido, valorRecebido, forma, quando (ISO), cliente, atendente, itens[{name,quantity,price}],
 *          total, pagamentos[{method,value,date,discount}], pago, entrega (ISO|null) }
 */
function montarArvore(d, logo) {
  const codigo = String(d.pedido || '').slice(-6).toUpperCase();
  const falta = Math.max(0, Math.round((Number(d.total) - Number(d.pago)) * 100) / 100);
  const itens = (Array.isArray(d.itens) ? d.itens : []).filter((i) => i && i.name).slice(0, 12);
  const pagamentos = (Array.isArray(d.pagamentos) ? d.pagamentos : []).filter((p) => Number(p?.value) > 0).slice(-6);
  const cmyk = h('div', { width: LARGURA, height: 10 }, ...['#e6007e', '#ffd400', '#009fe3'].map((c) => h('div', { flex: 1, backgroundColor: c })));

  return h('div', { flexDirection: 'column', width: LARGURA, backgroundColor: '#ffffff', fontFamily: 'Inter', color: '#111827' },
    cmyk,
    h('div', { flexDirection: 'column', alignItems: 'center', padding: '40px 0 46px', width: LARGURA },
      img(logo, { width: 172, height: 172, borderRadius: 86 }),
      h('div', { marginTop: 18, fontSize: 40, fontWeight: 800, letterSpacing: 1 },
        h('span', {}, EMPRESA.nome), h('span', { color: '#dc2626', marginLeft: 12 }, EMPRESA.destaque)),
      h('div', { fontSize: 22, color: '#6b7280', marginTop: 6 }, `CNPJ ${EMPRESA.cnpj}`),
      h('div', { fontSize: 22, color: '#6b7280', marginTop: 2 }, EMPRESA.cidade),

      h('div', { alignItems: 'center', gap: 16, marginTop: 34 },
        h('div', { width: 52, height: 52, borderRadius: 26, backgroundColor: '#10b981', alignItems: 'center', justifyContent: 'center' }, img(CHECK, { width: 32, height: 32 })),
        h('span', { fontSize: 30, fontWeight: 800, color: '#047857' }, 'PAGAMENTO CONFIRMADO')),
      h('div', { fontSize: 22, fontWeight: 600, color: '#6b7280', letterSpacing: 2, marginTop: 16 }, 'VALOR RECEBIDO'),
      h('div', { fontSize: 64, fontWeight: 800, marginTop: 2 }, brl(d.valorRecebido)),

      tracejado(),
      linha('Comprovante', `#${codigo}`),
      linha('Data / hora', dataHora(d.quando)),
      linha('Forma', ROTULO[d.forma] || String(d.forma || 'PIX').toUpperCase()),
      linha('Cliente', nomeBonito(d.cliente) || 'Cliente'),
      d.atendente ? linha('Atendente', nomeBonito(d.atendente)) : null,

      itens.length ? tracejado() : null,
      itens.length ? h('div', { width: MIOLO, fontSize: 20, fontWeight: 800, color: '#6b7280', letterSpacing: 2, marginBottom: 10 }, `PEDIDO #${codigo}`) : null,
      ...itens.map((i) => {
        const q = Number(i.quantity) || 1;
        const nome = String(i.name).length > 34 ? `${String(i.name).slice(0, 33)}…` : String(i.name);
        return linha(`${q}x ${nome}`, brl((Number(i.price) || 0) * q), { fontSize: 22 });
      }),

      tracejado(),
      linha('Total do pedido', brl(d.total), { fontSize: 25 }),
      ...pagamentos.map((p) => linha(`${ROTULO[p.method] || p.method} ${diaHora(p.date)}`.trim(), brl(p.value), { fontSize: 25 })),
      linha('Total pago', brl(d.pago), { fontSize: 25 }),
      falta > 0.009
        ? h('div', { justifyContent: 'space-between', width: MIOLO - 48, marginTop: 12, padding: '18px 24px', borderRadius: 16, backgroundColor: '#fef2f2', color: '#b91c1c', fontFamily: 'Mono', fontSize: 25, fontWeight: 700 },
          h('span', {}, 'FALTA PAGAR'), h('span', {}, brl(falta)))
        : h('div', { justifyContent: 'center', width: MIOLO - 48, marginTop: 12, padding: '18px 24px', borderRadius: 16, backgroundColor: '#ecfdf5', color: '#047857', fontFamily: 'Mono', fontSize: 25, fontWeight: 700 },
          'PEDIDO QUITADO'),

      d.entrega ? tracejado() : null,
      d.entrega
        ? h('div', { flexDirection: 'column', width: MIOLO - 56, padding: '20px 26px', borderRadius: 20, backgroundColor: '#eff6ff', border: '2px solid #bfdbfe' },
          h('div', { fontSize: 20, fontWeight: 800, color: '#1d4ed8', letterSpacing: 2 }, 'ENTREGA AGENDADA'),
          h('div', { fontSize: 32, fontWeight: 800, color: '#1e3a8a', marginTop: 6 }, entregaTexto(d.entrega)))
        : null,

      tracejado(),
      h('div', { fontSize: 22, color: '#6b7280' }, 'Obrigado pela preferência!'),
      h('div', { fontSize: 22, color: '#6b7280', marginTop: 4 }, EMPRESA.assinatura),
      h('div', { fontSize: 20, fontWeight: 800, color: '#9ca3af', letterSpacing: 4, marginTop: 22 }, '— CUPOM NÃO FISCAL —'),
      h('div', { fontFamily: 'Mono', fontSize: 19, color: '#9ca3af', letterSpacing: 2, marginTop: 14 },
        `AUT ${codigo} · ${fmt(new Date(d.quando), { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '')} ${fmt(new Date(d.quando), { hour: '2-digit', minute: '2-digit' }).replace(':', '')}`),
    ),
    cmyk,
  );
}

/** Gera o PNG do cupom. Devolve um Buffer. */
export async function gerarCupomPng(dados) {
  const [{ default: satori }, { Resvg }] = await Promise.all([import('satori'), import('@resvg/resvg-js')]);
  const { fontes, logo } = carregarRecursos();
  const svg = await satori(montarArvore(dados, logo), { width: LARGURA, fonts: fontes });
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: LARGURA * 2 }, background: '#ffffff' }).render().asPng();
  return Buffer.from(png);
}

/** Gera o cupom e guarda no Storage (bucket whatsapp-media). Devolve a URL pública, ou null se falhar. */
export async function gerarCupomUrl(dados) {
  try {
    const png = await gerarCupomPng(dados);
    const digitos = String(dados.telefone || '').replace(/\D/g, '') || 'sem-telefone';
    const caminho = `enviados/${digitos}/${Date.now()}-cupom-${String(dados.pedido || '').slice(-6)}.png`;
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/whatsapp-media/${caminho}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'image/png' },
      body: png,
    });
    if (!r.ok) { console.warn('[cupom] upload falhou:', r.status, await r.text().catch(() => '')); return null; }
    return `${SUPABASE_URL}/storage/v1/object/public/whatsapp-media/${caminho}`;
  } catch (err) {
    console.warn('[cupom] não foi possível gerar o cupom:', err?.message || err);
    return null;
  }
}
