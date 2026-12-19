// LISTA DE LEADS COMPARTILHADA (espelho) -- Conversas, Funil e o popup de Mensagens leem DAQUI.
//
// Antes cada tela baixava a lista inteira de leads sozinha e baixava DE NOVO a cada mudanca em
// qualquer lead (toda mensagem que chegava mudava um lead => todas as telas abertas rebaixavam tudo).
// Agora: carrega uma vez, escuta o tempo real num canal so e aplica SO a linha que mudou (o aviso do
// Supabase ja traz o lead alterado). Lista inteira de novo so se o tempo real cair e voltar.

import { useSyncExternalStore } from 'react';
import { supabase } from '../supabase';

const EMPRESA = 'rafa-arts';
const PAGINA = 1000;

// COLUNAS DA LISTA (enxugamento 19/12): a carga da lista baixa SO as colunas que as telas
// realmente leem das linhas compartilhadas -- uniao do que mapLeadRow (Modules.tsx),
// mapearLeadDaLista (MessagesSidebarPopup.tsx) e o sino de notificacoes
// (NotificacaoPendenteBanner.tsx: id, phone, funnel_stage_id) usam. Coluna pesada que a
// lista nao usa (ex.: campos grandes do cadastro) NAO baixa mais a cada abertura/reconexao;
// quem precisa do lead completo busca ele sozinho (garantirLead segue com select('*')).
// O tempo real NAO muda: o aviso do Supabase continua trazendo a linha alterada e o merge
// em aplicarEvento e o mesmo. Se a consulta enxuta falhar (ex.: coluna renomeada no banco),
// carregarTudo cai UMA vez pro select('*') pra lista nunca ficar vazia por causa disso.
const COLUNAS_LISTA = [
  'id', 'company_id', 'full_name', 'whatsapp_name', 'contact_name', 'first_name', 'last_name',
  'phone', 'email', 'cpf_cnpj', 'city', 'state', 'priority', 'responsible_user_id',
  'funnel_id', 'funnel_stage_id', 'source_type',
  'last_message_text', 'last_message_direction', 'last_message_at', 'last_message_status', 'last_message_by',
  'last_client_message_text', 'last_client_message_at', 'waiting_since',
  'photo_url', 'estimated_value', 'order_summary', 'service_name', 'tags', 'tracking',
  'status', 'muted', 'unread', 'archived', 'created_by', 'updated_by', 'created_at', 'updated_at',
].join(',');

type Linha = Record<string, any> & { id: string };

let linhas = new Map<string, Linha>();
let carregado = false;
let carregando: Promise<void> | null = null;
let canal: any = null;
// Avisos que chegaram enquanto a lista inteira baixava: aplicados por cima no fim (senao a carga, mais velha, os apagaria).
let duranteCarga: Map<string, Linha | null> | null = null;
let jaConectou = false;
let versao = 0;
let instantaneo: { versao: number; linhas: Linha[]; carregado: boolean } = { versao: 0, linhas: [], carregado: false };
const ouvintes = new Set<() => void>();

const ms = (v: any) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : -Infinity; };
// Mesma ordem da consulta de antes: ultima mensagem (mais nova primeiro, vazios no fim), depois criacao.
const ordenar = (a: Linha, b: Linha) => (ms(b.last_message_at) - ms(a.last_message_at)) || (ms(b.created_at) - ms(a.created_at)) || String(a.id).localeCompare(String(b.id));

function avisar() {
  versao++;
  instantaneo = { versao, linhas: [...linhas.values()].sort(ordenar), carregado };
  ouvintes.forEach(f => { try { f(); } catch { /* um ouvinte com erro nao derruba os outros */ } });
}

async function carregarTudo(): Promise<void> {
  if (carregando) return carregando;
  carregando = (async () => {
    duranteCarga = new Map();
    const todos: Linha[] = [];
    // Tenta a consulta enxuta; se o BANCO rejeitar (coluna inexistente/renomeada), cai pro
    // select('*') nesta mesma carga -- a lista nao pode ficar vazia por causa do enxugamento.
    let colunas: string = COLUNAS_LISTA;
    for (let de = 0; ; de += PAGINA) {
      const { data, error } = await supabase.from('leads').select(colunas).eq('company_id', EMPRESA)
        .order('created_at', { ascending: true }).order('id', { ascending: true }).range(de, de + PAGINA - 1);
      if (error && colunas !== '*') {
        console.warn('[LEADS] consulta enxuta falhou, voltando ao select completo:', error);
        colunas = '*';
        todos.length = 0;
        de = -PAGINA;
        continue;
      }
      // Erro (rede, timeout): NAO apaga o que ja esta na tela; tenta de novo na proxima reconexao.
      if (error) { console.warn('[LEADS] falha ao carregar a lista (mantendo a atual):', error); return; }
      todos.push(...(((data || []) as unknown) as Linha[]));
      if (!data || data.length < PAGINA) break;
    }
    linhas = new Map(todos.map(l => [l.id, l]));
    for (const [id, l] of duranteCarga || []) { if (l) linhas.set(id, { ...(linhas.get(id) || {}), ...l }); else linhas.delete(id); }
    carregado = true;
    avisar();
  })().finally(() => { carregando = null; duranteCarga = null; });
  return carregando;
}

function aplicarEvento(payload: any) {
  const tipo = payload?.eventType;
  if (tipo === 'DELETE') {
    const id = payload.old?.id;
    if (id && duranteCarga) duranteCarga.set(id, null);
    if (id && linhas.delete(id)) avisar();
    return;
  }
  const nova = payload?.new as Linha | undefined;
  if (!nova?.id || (nova.company_id && nova.company_id !== EMPRESA)) return;
  // Junta com o que ja tinha: colunas grandes que nao mudaram podem nao vir no aviso.
  linhas.set(nova.id, { ...(linhas.get(nova.id) || {}), ...nova });
  if (duranteCarga) duranteCarga.set(nova.id, { ...(duranteCarga.get(nova.id) || {}), ...nova } as Linha);
  avisar();
}

function iniciar() {
  if (canal) return;
  canal = supabase.channel('leads-compartilhado')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'leads', filter: `company_id=eq.${EMPRESA}` }, aplicarEvento)
    .subscribe((status: string) => {
      if (status !== 'SUBSCRIBED') return;
      // 1a conexao: carga inicial. Reconexao (rede caiu, celular dormiu): pode ter perdido aviso => recarrega uma vez.
      if (!jaConectou) { jaConectou = true; if (!carregado) void carregarTudo(); }
      else void carregarTudo();
    });
  void carregarTudo();
}

// Voltou para o app depois de mais de 1 min fora (no iPhone o tempo real para em segundo plano e pode
// não avisar que caiu): recarrega a lista uma vez para não ficar com conversa velha.
let saiuEm = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { saiuEm = Date.now(); return; }
    if (canal && saiuEm && Date.now() - saiuEm > 60 * 1000) void carregarTudo();
    saiuEm = 0;
  });
}

function assinar(f: () => void) {
  ouvintes.add(f);
  iniciar();
  return () => { ouvintes.delete(f); };
}
const pegar = () => instantaneo;

/** Lista de leads (linhas cruas do banco, ja ordenadas pela ultima mensagem) compartilhada entre as telas. */
export function useLeadsCompartilhados() {
  return useSyncExternalStore(assinar, pegar, pegar);
}

/** Aplica na hora uma mudanca feita por esta tela (antes do aviso do tempo real chegar). */
export function atualizarLeadLocal(id: string, campos: Record<string, any>) {
  const atual = linhas.get(id);
  if (!atual) return;
  linhas.set(id, { ...atual, ...campos });
  avisar();
}

/** Forca recarregar a lista inteira (botao "Atualizar"). */
export function recarregarLeads() { return carregarTudo(); }

/** Busca um lead que ainda nao esta na lista (ex.: aberto por notificacao) e coloca nela. */
export async function garantirLead(id: string): Promise<Linha | null> {
  const ja = linhas.get(id);
  if (ja) return ja;
  const { data } = await supabase.from('leads').select('*').eq('id', id).maybeSingle();
  if (data) { linhas.set(data.id, data as Linha); avisar(); }
  return (data as Linha) || null;
}

// So para testes
export function _resetarParaTeste() { linhas = new Map(); carregado = false; carregando = null; canal = null; duranteCarga = null; jaConectou = false; versao = 0; instantaneo = { versao: 0, linhas: [], carregado: false }; ouvintes.clear(); }
export const _aplicarEventoParaTeste = aplicarEvento;
