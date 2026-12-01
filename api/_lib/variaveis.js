// Variáveis entre chaves nas mensagens dos bots: {nome}, {data}, {valor}, {atendente}...
// A lista (com exemplos) também é usada pela tela, em src/lib/variaveis.ts — mantenha as duas iguais.
// Variável sem dado (ex.: lead sem valor) SOME do texto, para o cliente nunca ver "{valor}".
import { agoraLocal, lerAgente, textoHorario } from './agente.js';
import { carregarConfigRobozinho } from './conhecimento.js';

import { SUPABASE_URL, supabaseHeaders } from './whatsapp-config.js';
const COMPANY_ID = 'rafa-arts';
const FUSO = 'America/Santarem';

async function rest(caminho) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { headers: supabaseHeaders({}), signal: AbortSignal.timeout(6000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const fmtData = (d) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
const fmtHora = (d) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const fmtDia = (d) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, weekday: 'long' }).format(d);
const fmtReal = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? '' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
function fmtTelefone(t) {
  let d = String(t || '').replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}
function maisDiasUteis(n, base = new Date()) {
  const d = new Date(base);
  let faltam = n;
  while (faltam > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dia = agoraLocal(d).dia;
    if (dia !== 0 && dia !== 6) faltam--;
  }
  return d;
}

/** Busca uma vez por envio: lead da conversa, etapa, atendente, dados da empresa e horário. */
export async function carregarContexto(phone, vars = {}) {
  const dig = String(phone || '').replace(/\D/g, '');
  const fim8 = dig.slice(-8);
  const [leads, cfg, robo] = await Promise.all([
    fim8 ? rest(`leads?company_id=eq.${COMPANY_ID}&phone=ilike.*${fim8}*&status=neq.EXCLUIDO&select=id,full_name,first_name,contact_name,whatsapp_name,phone,estimated_value,order_summary,service_name,funnel_stage_id,responsible_user_id&order=updated_at.desc&limit=1`) : null,
    rest(`configuracoes?company_id=eq.${COMPANY_ID}&select=contact_endereco,contact_whatsapp&limit=1`),
    carregarConfigRobozinho().catch(() => null),
  ]);
  const lead = leads?.[0] || null;
  const [etapa, responsavel] = await Promise.all([
    lead?.funnel_stage_id ? rest(`funnel_stages?id=eq.${lead.funnel_stage_id}&select=name&limit=1`) : null,
    (vars.atendenteId || lead?.responsible_user_id) ? rest(`usuarios?id=eq.${vars.atendenteId || lead.responsible_user_id}&select=name&limit=1`) : null,
  ]);
  let horario = '';
  try { horario = textoHorario(lerAgente(robo?.qr).respostaAutomatica.horario).replace(/^Nosso horário:\n/, ''); } catch { /* sem horário */ }
  return {
    phone: dig, lead,
    etapa: etapa?.[0]?.name || '',
    atendente: vars.atendente || responsavel?.[0]?.name || '',
    endereco: cfg?.[0]?.contact_endereco || '',
    whatsapp: cfg?.[0]?.contact_whatsapp || '',
    horario,
  };
}

/** Troca as variáveis do texto. `ctx` vem de carregarContexto (pode faltar: aí só o básico). */
export function preencherVariaveis(texto, vars = {}, ctx = {}, agora = new Date()) {
  if (!texto || !String(texto).includes('{')) return String(texto || '');
  const { hora } = agoraLocal(agora);
  const lead = ctx.lead || {};
  const nomeWhats = String(vars.nome || lead.whatsapp_name || '').trim();
  const nomeContato = String(lead.contact_name || lead.full_name || '').trim();
  const nomeCompleto = nomeWhats || nomeContato;
  const valor = lead.estimated_value;
  const amanha = new Date(agora.getTime() + 86400000);
  const base = {
    saudacao: hora < 5 ? 'Boa noite' : hora < 12 ? 'Bom dia' : hora < 18 ? 'Boa tarde' : 'Boa noite',
    nome: nomeCompleto.split(/\s+/)[0] || '',
    nome_completo: nomeCompleto,
    nome_contato: nomeContato,
    telefone: fmtTelefone(ctx.phone || lead.phone),
    ultima_mensagem: String(vars.ultimaMensagem || ''),
    data: fmtData(agora),
    hora: fmtHora(agora),
    dia_semana: fmtDia(agora),
    amanha: fmtData(amanha),
    atendente: ctx.atendente || '',
    empresa: 'Rafa Arts Graphics',
    whatsapp_empresa: ctx.whatsapp || '',
    horario_funcionamento: ctx.horario || '',
    endereco: ctx.endereco || '',
    etapa: ctx.etapa || '',
    servico: String(lead.order_summary || lead.service_name || ''),
    valor: fmtReal(valor),
    entrada_50: valor ? fmtReal(Number(valor) / 2) : '',
    protocolo: `RA-${agoraLocal(agora).chave.replace(/-/g, '')}-${String(Math.floor(1000 + Math.random() * 9000))}`,
    numero_aleatorio: String(Math.floor(1000 + Math.random() * 9000)),
  };
  return String(texto)
    .replace(/\{data_mais_(\d{1,2})\}/g, (_, n) => fmtData(maisDiasUteis(Number(n), agora)))
    .replace(/\{([a-z_0-9]+)\}/g, (inteiro, chave) => (chave in base ? base[chave] : inteiro))
    .replace(/,\s*!/g, '!')            // "Olá, !" quando falta o nome
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.!?])/g, '$1');
}
