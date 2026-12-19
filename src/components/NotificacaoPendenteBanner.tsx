import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, BadgeDollarSign, Bell, BellRing, Check, CheckCircle2, User, Users } from 'lucide-react';
import { supabase } from '../supabase';
import type { AppUser } from '../types';
import { cn } from './SharedUI';
import { FotoNotificacao, showAlert } from '../lib/notify';
import { ehUuid } from '../lib/uuid';
import { chaveDoContato, variantesTelefoneBR } from '../lib/phone';
import { numeroDoPedido, tituloDoPagamento, type PagamentoRecebido } from '../lib/pagamentoRecebido';
import { conversaLiberadaNosAvisos, leadEmEtapaPermitida, usePermissoesEtapas } from '../lib/permissoesEtapa';
import { useLeadsCompartilhados } from '../lib/leadsStore';

// NOTIFICACAO PENDENTE de uma conversa (tabela crm_notifications -- ja existe em producao,
// espelho em supabase/create_crm_notifications.sql). Desde a migration "formato enxuto" (23/09) e
// UMA LINHA POR CONVERSA (UNIQUE company_id + phone, com waiting_since) -- NAO existe mais a coluna
// message_id. O gatilho do banco (crm_notify_incoming_message) cria/atualiza a linha a cada mensagem
// recebida. Consultar por message_id devolve 400 (coluna inexistente): busque por company_id + phone.
//
// REGRA PRINCIPAL: visualizar a mensagem != resolver a notificacao.
//   * Abrir a conversa, clicar na notificacao ou rolar ate a mensagem NAO resolvem nada: este
//     arquivo so LE a tabela, e o unico UPDATE que existe e `marcarNotificacoesResolvidas`,
//     chamado exclusivamente pelo botao "Marcar como resolvido".
//   * Nao chame `marcarNotificacoesResolvidas` de nenhum efeito, abertura de conversa ou
//     clique em aviso.
//   * Mensagem que chega DEPOIS de resolvido cria uma linha 'pending' nova (o gatilho faz isso),
//     e o aviso reaparece.

export type NotificacaoPendente = {
  ids: string[];           // ids das linhas pendentes agrupadas -- sao exatamente elas que o botao resolve
  phone: string;
  leadId?: string;         // crm_notifications.lead_id (pode ser nulo se o gatilho nao achou o lead)
  messageCount: number;    // quantas mensagens do cliente ficaram agrupadas
  title?: string;
  senderName?: string;
  photoUrl?: string;
  lastMessageText?: string;
  lastMessageAt?: string;
  isGroup: boolean;
  groupId?: string;        // whatsapp_groups.id (so quando isGroup) -- base da permissao por grupo
};

const agruparNotificacoes = (rows: any[]): NotificacaoPendente | null => {
  if (!rows.length) return null;
  const primeira = rows[0];                // ordenadas da mais antiga pra mais nova
  const ultima = rows[rows.length - 1];
  return {
    ids: rows.map(r => r.id),
    phone: primeira.phone,
    leadId: ultima.lead_id || primeira.lead_id || undefined,
    messageCount: rows.length,
    title: ultima.title || undefined,
    senderName: ultima.sender_name || undefined,
    photoUrl: ultima.photo_url || undefined,
    lastMessageText: ultima.preview || undefined,
    lastMessageAt: ultima.message_at || undefined,
    isGroup: !!ultima.is_group,
    groupId: ultima.group_id || undefined,
  };
};

// O Supabase devolve no MAXIMO 1000 linhas por consulta. Como e UMA linha por mensagem, com muitos avisos
// pendentes (grupos movimentados chegam a centenas) a leitura antiga com .limit(1000) pegava so as MAIS ANTIGAS:
// conversas novas de cliente nem apareciam no sino e as demais ficavam com contagem/previa/horario velhos.
// Aqui le em paginas, da mais antiga pra mais nova (desempate pelo id, pra paginacao nao pular linha), ate acabar.
const TAMANHO_PAGINA = 1000;
const MAX_PAGINAS = 50; // trava de seguranca (50 mil linhas)
export const lerTodasPendentes = async (filtrar?: (q: any) => any): Promise<{ data: any[]; error: any }> => {
  const todas: any[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    let consulta: any = supabase.from('crm_notifications').select('*').eq('company_id', 'rafa-arts').eq('status', 'pending');
    if (filtrar) consulta = filtrar(consulta);
    const { data, error } = await consulta
      .order('message_at', { ascending: true })
      .order('id', { ascending: true })
      .range(pagina * TAMANHO_PAGINA, (pagina + 1) * TAMANHO_PAGINA - 1);
    if (error) return { data: [], error };
    todas.push(...(data || []));
    if (!data || data.length < TAMANHO_PAGINA) break;
  }
  return { data: todas, error: null };
};

/**
 * Notificacao PENDENTE da conversa (agrupando as mensagens pendentes do contato/grupo).
 * Somente leitura + tempo real. `refreshKey` (ex: quantidade de mensagens do chat) forca uma
 * nova leitura -- garante que o aviso aparece mesmo se o Realtime falhar.
 * Se a tabela nao estiver acessivel, simplesmente nao mostra nada.
 */
export function useNotificacaoPendente(phone?: string | null, refreshKey?: number) {
  const [notificacao, setNotificacao] = useState<NotificacaoPendente | null>(null);

  const recarregar = useCallback(async () => {
    if (!phone) { setNotificacao(null); return; }
    const { data, error } = await lerTodasPendentes(q => q.in('phone', variantesDaConversa(phone)));
    if (error) { setNotificacao(null); return; }
    setNotificacao(agruparNotificacoes(data || []));
  }, [phone]);

  useEffect(() => { recarregar(); }, [recarregar, refreshKey]);

  useEffect(() => {
    if (!phone) return;
    // Nome UNICO por inscricao: dois chats do mesmo telefone montados juntos compartilhavam o canal e um removia o do outro.
    const channel = supabase
      .channel(`chat-notificacao-${phone}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'crm_notifications', filter: 'company_id=eq.rafa-arts' }, (payload: any) => {
        const alvo = payload?.new?.phone ?? payload?.old?.phone;
        if (alvo === undefined || mesmaConversa(alvo, phone)) recarregar();
      })
      // Conexao caiu e voltou (computador dormiu, rede oscilou): eventos perdidos nesse intervalo sao recuperados por releitura.
      .subscribe((status: string) => { if (status === 'SUBSCRIBED') recarregar(); });
    return () => { supabase.removeChannel(channel); };
  }, [phone, recarregar]);

  return { notificacao, recarregar, limpar: () => setNotificacao(null) };
}

/**
 * UNICO ponto que resolve notificacoes. So o botao "Marcar como resolvido" chama isto.
 * Resolve SOMENTE as linhas que o aviso mostrava (`ids`): se chegou mensagem nova enquanto o
 * aviso estava na tela, ela nasce pendente e NAO e resolvida junto.
 */
export async function marcarNotificacoesResolvidas(ids: string[], resolvidoPor?: string | null, ateMensagemEm?: string | null): Promise<boolean> {
  // Um id fora do formato uuid derruba o lote inteiro com 400 (22P02): filtra antes de montar a consulta.
  ids = ids.filter(ehUuid);
  if (!ids.length) return true;
  // Em lotes: `.in('id', ...)` vai na URL, e centenas de ids de uma vez (grupo movimentado) passam do limite dela.
  const quando = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 100) {
    const lote = ids.slice(i, i + 100);
    // Ha UMA linha por conversa: mensagem nova atualiza a MESMA linha (message_at avanca). `ateMensagemEm` (message_at
    // que o usuario viu, string original do banco) impede que o clique resolva tambem uma mensagem que chegou depois.
    let consulta = supabase
      .from('crm_notifications')
      .update({ status: 'resolved', resolved_at: quando, resolved_by: resolvidoPor || null })
      .in('id', lote)
      .eq('status', 'pending');
    if (ateMensagemEm) consulta = consulta.lte('message_at', ateMensagemEm);
    const { error } = await consulta;
    if (error) {
      console.error('Erro ao marcar notificacao como resolvida:', error);
      return false;
    }
    // O UPDATE nao avisa quando nenhuma linha foi alterada (RLS/filtro): confere no banco se alguma continua pendente
    // com a mensagem que o usuario viu. Se continua, NAO foi resolvida -- quem chamou nao pode mostrar sucesso.
    let restantes = supabase.from('crm_notifications').select('id').in('id', lote).eq('status', 'pending');
    if (ateMensagemEm) restantes = restantes.lte('message_at', ateMensagemEm);
    const { data: aindaPendentes, error: erroConfere } = await restantes;
    if (erroConfere) {
      console.error('Erro ao conferir notificacao resolvida:', erroConfere);
      return false;
    }
    if (aindaPendentes && aindaPendentes.length > 0) {
      console.error('Notificacao continua pendente apos o UPDATE (nenhuma linha alterada):', aindaPendentes.map((r: any) => r.id));
      return false;
    }
  }
  return true;
}

/** Telefones em que a MESMA conversa pode estar gravada (com/sem 55, com/sem nono digito). Igualdade exata, nunca parcial. */
const variantesDaConversa = (phone?: string | null): string[] => {
  const bruto = String(phone ?? '').trim();
  const v = new Set<string>(variantesTelefoneBR(bruto));
  if (bruto) v.add(bruto);
  return [...v];
};
export const mesmaConversa = (a?: string | null, b?: string | null): boolean => {
  const ca = chaveDoContato(a), cb = chaveDoContato(b);
  return !!ca && ca === cb;
};

/**
 * Acha o(s) lead(s) da conversa SEM correspondencia parcial: 1) lead_id da notificacao; 2) telefone em qualquer formato
 * equivalente (variantes); 3) telefone gravado com mascara, comparando o numero NORMALIZADO por igualdade. Devolve `erro`
 * quando a consulta falha (diferente de "nao existe"), para quem chamou nao tratar erro como lead apagado.
 */
export const buscarLeadsDaConversa = async (phone?: string | null, leadId?: string | null): Promise<{ ids: string[]; erro: any }> => {
  const chave = chaveDoContato(phone);
  try {
    if (leadId && ehUuid(leadId)) {
      const { data, error } = await supabase.from('leads').select('id').eq('id', leadId).eq('company_id', 'rafa-arts').limit(1);
      if (error) return { ids: [], erro: error };
      if (data?.[0]?.id) return { ids: [data[0].id], erro: null };
    }
    if (!chave) return { ids: [], erro: null };
    const exatos = await supabase.from('leads').select('id').eq('company_id', 'rafa-arts')
      .in('phone', variantesDaConversa(phone)).order('updated_at', { ascending: false }).limit(10);
    if (exatos.error) return { ids: [], erro: exatos.error };
    if (exatos.data?.length) return { ids: exatos.data.map((l: any) => l.id), erro: null };
    // Telefone com mascara ("(93) 99233-2012"): os 4 ultimos digitos continuam contiguos; o resto e conferido por igualdade.
    const fim = chave.slice(-4);
    if (fim.length < 4) return { ids: [], erro: null };
    const cand = await supabase.from('leads').select('id, phone').eq('company_id', 'rafa-arts')
      .ilike('phone', `%${fim}`).order('updated_at', { ascending: false }).limit(300);
    if (cand.error) return { ids: [], erro: cand.error };
    return { ids: (cand.data || []).filter((l: any) => mesmaConversa(l.phone, phone)).map((l: any) => l.id), erro: null };
  } catch (erro) {
    return { ids: [], erro };
  }
};

/** Resolve as notificacoes pendentes da conversa (telefone em formatos equivalentes, igualdade exata) e limpa a espera dos leads dela. */
export const resolverConversaPorTelefone = async (
  phone: string,
  opts: { leadId?: string | null; resolvidoPor?: string | null; ateMensagemEm?: string | null } = {}
): Promise<boolean> => {
  const { data, error } = await supabase.from('crm_notifications').select('id').eq('company_id', 'rafa-arts')
    .in('phone', variantesDaConversa(phone)).eq('status', 'pending');
  if (error) { console.error('Erro ao buscar notificacoes da conversa:', error); return false; }
  const ok = await marcarNotificacoesResolvidas((data || []).map((r: any) => r.id), opts.resolvidoPor, opts.ateMensagemEm);
  // Falhou ao salvar a notificacao: nao mexe no lead (senao o lembrete some e a notificacao fica pendente sem ninguem saber).
  if (!ok) return false;
  const { ids } = await buscarLeadsDaConversa(phone, opts.leadId);
  if (ids.length) {
    const { error: e2 } = await supabase.from('leads')
      .update({ waiting_since: null, unread: false, last_message_direction: 'resolved', updated_at: new Date().toISOString() })
      .in('id', ids);
    if (e2) { console.error('Erro ao limpar espera do lead:', e2); return false; }
  }
  return true;
};

export const NotificacaoPendenteBanner = ({
  notificacao,
  onResolver,
  resolvendo,
}: {
  notificacao: NotificacaoPendente;
  onResolver: () => void;       // clique explicito no botao
  resolvendo?: boolean;
}) => {
  const n = notificacao.messageCount;
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/20 text-xs flex-shrink-0">
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <AlertTriangle size={13} className="text-amber-400 shrink-0" />
        <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider shrink-0">
          Notificação pendente{n > 1 ? ` (${n})` : ''}:
        </span>
        {notificacao.lastMessageText && (
          <span className="text-[11px] text-white/80 truncate font-normal">
            {notificacao.lastMessageText}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onResolver}
          disabled={resolvendo}
          title="Abrir a conversa não resolve a notificação — só este botão"
          className={cn(
            "shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-[9.5px] font-bold uppercase tracking-wider transition-colors cursor-pointer",
            "border-emerald-500/40 bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
          )}
        >
          <CheckCircle2 size={11} />
          <span>Resolvido</span>
        </button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------------------------
// LISTA GLOBAL de notificacoes pendentes (sino no topo do CRM) + permissao por usuario.
// Continua valendo a REGRA PRINCIPAL: nada aqui resolve notificacao. Abrir a lista, clicar num
// item ou abrir a conversa so NAVEGA; quem resolve e apenas `marcarNotificacoesResolvidas`,
// chamado pelo botao "Marcar como resolvido" do aviso dentro da conversa.
// ---------------------------------------------------------------------------------------------

/** Quem pode ver notificacoes de mensagens: administrador ou quem tem "ver" no modulo Mensagens. */
export const usuarioPodeVerMensagens = (user?: AppUser | null): boolean =>
  !!(user?.isAdmin || user?.modulePermissions?.messages?.view);

/**
 * Grupos que ESTE usuario pode ver, ja liberados (visivel = true): usuario comum = vinculado a ele em
 * user_whatsapp_groups; administrador = marcado com admin_ve em whatsapp_groups (o login do admin nao e
 * uuid de `usuarios`). As duas escolhas sao feitas na tela Grupos do WhatsApp. Em caso de erro devolve
 * vazio (esconde, nunca vaza).
 */
// Guarda por 60 s: cada mensagem de grupo que chega consultava isto de novo (milhares de consultas por dia).
let cachePermitidos: { chave: string; em: number; set: Set<string> } | null = null;
export const carregarGruposPermitidos = async (userId?: string | null, isAdmin = false): Promise<Set<string>> => {
  if (!userId) return new Set();
  const chave = `${userId}|${isAdmin ? 1 : 0}`;
  if (cachePermitidos && cachePermitidos.chave === chave && Date.now() - cachePermitidos.em < 60 * 1000) return cachePermitidos.set;
  const set = await carregarGruposPermitidosDoBanco(userId, isAdmin);
  cachePermitidos = { chave, em: Date.now(), set };
  return set;
};
const carregarGruposPermitidosDoBanco = async (userId: string, isAdmin: boolean): Promise<Set<string>> => {
  try {
    if (isAdmin) {
      const { data, error } = await supabase.from('whatsapp_groups').select('id').eq('company_id', 'rafa-arts').eq('visivel', true).eq('admin_ve', true);
      if (error) return new Set();
      return new Set((data || []).map((g: any) => g.id));
    }
    const [vinculos, grupos] = await Promise.all([
      supabase.from('user_whatsapp_groups').select('group_id').eq('user_id', userId),
      supabase.from('whatsapp_groups').select('id').eq('company_id', 'rafa-arts').eq('visivel', true),
    ]);
    if (vinculos.error || grupos.error) return new Set();
    const liberados = new Set((grupos.data || []).map((g: any) => g.id));
    return new Set((vinculos.data || []).map((v: any) => v.group_id).filter((id: string) => liberados.has(id)));
  } catch {
    return new Set();
  }
};

/** Conversa comum: qualquer usuario com acesso a Mensagens. Grupo: so se o grupo esta no conjunto permitido. */
export const notificacaoVisivelParaUsuario = (row: { is_group?: boolean; group_id?: string | null }, podeVerMensagens: boolean, gruposPermitidos: Set<string>): boolean => {
  if (!podeVerMensagens) return false;
  if (row.is_group) return !!row.group_id && gruposPermitidos.has(row.group_id);
  return true;
};

/** "14:32" se for de hoje, "18/09 14:32" nos outros dias. */
export const formatarHoraNotificacao = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const hoje = new Date();
  if (d.toDateString() === hoje.toDateString()) return hora;
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hora}`;
};

/**
 * Dados da notificacao gerada por UMA mensagem (nome/grupo, foto, previa, horario) + se o usuario
 * pode ve-la. Usado pelo aviso na tela / notificacao nativa quando a mensagem chega. O gatilho do
 * banco roda na mesma transacao da mensagem, entao a linha ja existe; tenta de novo uma vez
 * por garantia. `null` = sem linha (gatilho falhou): quem chamou cai no comportamento antigo.
 */
// Freio contra tempestade de erros: se a consulta falhar (schema, permissao, rede), NAO insiste a cada
// mensagem que chega. Cada falha seguida dobra a pausa (15s, 30s, 60s... ate 5 min); um sucesso zera.
// Durante a pausa retorna null e quem chamou cai no comportamento antigo (aviso sem dados da notificacao).
const PAUSA_BASE_MS = 15_000;
const PAUSA_MAX_MS = 5 * 60_000;
const freioBusca = { falhasSeguidas: 0, pausadoAte: 0 };

export const buscarNotificacaoDaMensagem = async (phone?: string | null, user?: AppUser | null) => {
  const telefone = String(phone ?? '').trim();
  if (!telefone) return null;
  if (Date.now() < freioBusca.pausadoAte) return null;
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const { data, error } = await supabase.from('crm_notifications').select('*').eq('company_id', 'rafa-arts').eq('phone', telefone).limit(1);
    if (error) {
      freioBusca.falhasSeguidas += 1;
      freioBusca.pausadoAte = Date.now() + Math.min(PAUSA_MAX_MS, PAUSA_BASE_MS * 2 ** (freioBusca.falhasSeguidas - 1));
      console.warn('Consulta a crm_notifications falhou; pausando novas tentativas:', error.message || error);
      return null;
    }
    freioBusca.falhasSeguidas = 0;
    freioBusca.pausadoAte = 0;
    const row = data?.[0];
    if (row) {
      const permitidos = row.is_group ? await carregarGruposPermitidos(user?.id, !!user?.isAdmin) : new Set<string>();
      // Permissão de ETAPA do funil: conversa de lead em etapa que o usuário não pode ver
      // também não aparece em aviso nenhum (nome/foto/prévia vazariam a conversa restrita).
      const etapaLiberada = row.is_group ? true : await conversaLiberadaNosAvisos(row.lead_id, row.phone, user).catch(() => true);
      return {
        visivel: notificacaoVisivelParaUsuario(row, usuarioPodeVerMensagens(user), permitidos) && etapaLiberada,
        title: (row.title as string | null) || undefined,
        photoUrl: (row.photo_url as string | null) || undefined,
        preview: (row.preview as string | null) || undefined,
        messageAt: (row.message_at as string | null) || undefined,
        isGroup: !!row.is_group,
      };
    }
    if (tentativa === 0) await new Promise(r => setTimeout(r, 400));
  }
  return null;
};

/**
 * Todas as notificacoes PENDENTES que o usuario pode ver, ja AGRUPADAS por cliente/grupo
 * (uma entrada por conversa, com a mensagem mais antiga pendente como alvo do clique).
 * `itens.length` e o contador do sino. Tempo real + releitura a cada 60s como garantia.
 */
export function useNotificacoesPendentes(user?: AppUser | null) {
  const [itens, setItens] = useState<NotificacaoPendente[]>([]);
  const userId = user?.id;
  const podeVer = usuarioPodeVerMensagens(user);

  const recarregar = useCallback(async () => {
    if (!userId || !podeVer) { setItens([]); return; }
    try {
      const [resp, permitidos] = await Promise.all([
        lerTodasPendentes(),
        carregarGruposPermitidos(userId, !!user?.isAdmin),
      ]);
      if (resp.error) return; // mantem o que ja esta na tela em vez de zerar o contador por erro de rede
      const porConversa = new Map<string, any[]>();
      for (const row of resp.data || []) {
        if (!notificacaoVisivelParaUsuario(row, podeVer, permitidos)) continue;
        const lista = porConversa.get(row.phone) || [];
        lista.push(row);
        porConversa.set(row.phone, lista);
      }
      const agrupadas = Array.from(porConversa.values())
        .map(agruparNotificacoes)
        .filter((n): n is NotificacaoPendente => !!n)
        .sort((a, b) => new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime());
      setItens(agrupadas);
    } catch (e) {
      console.warn('Falha ao carregar notificacoes pendentes:', e);
    }
  }, [userId, podeVer, user?.isAdmin]);

  // Varias mensagens seguidas geram varios eventos: em vez de disparar uma leitura por evento, faz uma por vez e,
  // se chegou evento no meio, repete UMA vez no fim (o sino atualiza na hora e sem sobrecarregar).
  const emAndamento = useRef(false);
  const repetir = useRef(false);
  const recarregarSemAtropelar = useCallback(async () => {
    if (emAndamento.current) { repetir.current = true; return; }
    emAndamento.current = true;
    try {
      do { repetir.current = false; await recarregar(); } while (repetir.current);
    } finally {
      emAndamento.current = false;
    }
  }, [recarregar]);

  useEffect(() => {
    recarregarSemAtropelar();
    if (!userId || !podeVer) return;
    const channel = supabase
      .channel('notificacoes-pendentes-globais')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'crm_notifications', filter: 'company_id=eq.rafa-arts' }, recarregarSemAtropelar)
      .subscribe((status: string) => { if (status === 'SUBSCRIBED') recarregarSemAtropelar(); });
    // Rede de seguranca (o tempo real ja avisa na hora): confere a cada 5 min.
    const timer = setInterval(recarregarSemAtropelar, 5 * 60 * 1000);
    // Aba/celular em segundo plano: o navegador segura timers e pausa a conexao em tempo real, entao os avisos
    // "chegavam atrasados". Ao voltar pra tela (ou a internet voltar), le na hora.
    const aoVoltar = () => { if (document.visibilityState === 'visible') recarregarSemAtropelar(); };
    document.addEventListener('visibilitychange', aoVoltar);
    window.addEventListener('focus', aoVoltar);
    window.addEventListener('online', aoVoltar);
    return () => {
      supabase.removeChannel(channel);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
      window.removeEventListener('focus', aoVoltar);
      window.removeEventListener('online', aoVoltar);
    };
  }, [recarregarSemAtropelar, userId, podeVer]);

  // Permissão de ETAPA do funil no SINO: item de conversa individual cujo lead está numa etapa
  // que o usuário não pode ver some da lista (e do contador do sino). Grupo não tem etapa.
  // Enquanto a lista compartilhada de leads ou o mapa de etapas não carregou, o item de lead
  // COM etapa fica de fora (não vaza); lead sem correspondência na lista mantém o comportamento.
  const compartilhados = useLeadsCompartilhados();
  const mapaEtapas = usePermissoesEtapas();
  const indiceLeads = useMemo(() => {
    const porId = new Map<string, any>();
    const porTelefone = new Map<string, any>();
    for (const l of (compartilhados.linhas || []) as any[]) {
      if (l?.id) porId.set(String(l.id), l);
      const tel = String(l?.phone || '').replace(/\D/g, '');
      if (tel && !porTelefone.has(tel)) porTelefone.set(tel, l);
    }
    return { porId, porTelefone };
  }, [compartilhados]);
  const itensVisiveis = useMemo(() => itens.filter(n => {
    if (n.isGroup) return true;
    const digitos = String(n.phone || '').replace(/\D/g, '');
    const lead = (n.leadId ? indiceLeads.porId.get(n.leadId) : undefined)
      || (digitos ? indiceLeads.porTelefone.get(digitos) : undefined);
    if (!lead || !lead.funnel_stage_id) return true;
    if (!compartilhados.carregado || !mapaEtapas) return false;
    return leadEmEtapaPermitida(lead, mapaEtapas, user);
  }), [itens, indiceLeads, compartilhados.carregado, mapaEtapas, user]);

  return { itens: itensVisiveis, recarregar: recarregarSemAtropelar };
}

/** Nome exibido no item: titulo/remetente; sem nome, o telefone (contato) ou "Grupo" (JID de grupo nao e legivel). */
const nomeDaNotificacao = (n: NotificacaoPendente): string =>
  (n.title || n.senderName || '').trim() || (n.isGroup ? 'Grupo' : n.phone || 'Contato');

/** Inicial do avatar sem foto. Nome que e so numero/telefone nao vira "inicial": cai no icone de pessoa. */
const inicialDoNome = (nome: string): string | null => {
  const c = nome.trim().charAt(0);
  if (!c || /^[\d+\s()-]+$/.test(nome.trim())) return null;
  return /[\p{L}\p{N}]/u.test(c) ? c.toUpperCase() : null;
};

const AvatarSemFoto = ({ n }: { n: NotificacaoPendente }) => {
  const inicial = n.isGroup ? null : inicialDoNome(nomeDaNotificacao(n));
  return (
    <div className="w-10 h-10 rounded-full bg-primary-500/15 text-primary-400 flex items-center justify-center shrink-0 text-sm font-black">
      {n.isGroup ? <Users size={18} /> : inicial ? inicial : <User size={18} />}
    </div>
  );
};

const LARGURA_PAINEL = 384;   // sm:w-96
const MARGEM_TELA = 12;

/**
 * Sino com o contador de notificacoes pendentes (central de notificacoes). Cada item e UMA conversa
 * (as mensagens pendentes do mesmo cliente/grupo ja vem agrupadas) com foto, nome, previa e horario;
 * clicar leva direto a conversa, posicionada na mensagem que gerou a notificacao.
 * Clicar NAO resolve: o item continua na lista ate alguem usar "Marcar como resolvido".
 *
 * O painel e desenhado por PORTAL em document.body, posicionado com `fixed` a partir do botao e
 * limitado a tela. Dentro do <nav> ele ficava preso: o nav tem backdrop-filter (que faz o `fixed`
 * dos filhos virar relativo ao nav, quebrando o "clicar fora") e cria contexto de empilhamento
 * z-40 (o painel z-50 nao passava do conteudo da pagina). No celular, `absolute right-0` com
 * largura de 100vw saia pela esquerda da tela.
 */
export const NotificacoesPendentesBell = ({
  itens,
  onAbrir,
  onResolver,
  pagamentos = [],
  onAbrirPagamento,
  onDispensarPagamento,
  onMarcarTodosPagamentos,
}: {
  itens: NotificacaoPendente[];
  onAbrir: (n: NotificacaoPendente) => void;
  onResolver?: (n: NotificacaoPendente) => void;
  // Pagamentos recebidos POR LINK (so os ainda nao vistos aparecem aqui). Abrir a nota ja tira o item do sino.
  // Ficam fora de `itens` de proposito: nao entram no lembrete de 5 em 5 minutos das mensagens.
  pagamentos?: PagamentoRecebido[];
  onAbrirPagamento?: (p: PagamentoRecebido) => void;
  onDispensarPagamento?: (p: PagamentoRecebido) => void;
  onMarcarTodosPagamentos?: () => void;
}) => {
  const [aberto, setAberto] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const [resolvendoPhones, setResolvendoPhones] = useState<Set<string>>(new Set());
  const [resolvendoTodas, setResolvendoTodas] = useState(false);
  // Itens resolvidos COM sucesso neste computador (conversa + horario da mensagem vista): somem do sino na hora, sem esperar o
  // Realtime. Nunca entra aqui o que falhou ao salvar, e uma mensagem nova (horario diferente) volta a aparecer normalmente.
  const [resolvidasLocal, setResolvidasLocal] = useState<Set<string>>(new Set());
  const chaveResolvida = (n: NotificacaoPendente) => `${n.phone}|${n.lastMessageAt || ''}`;
  const botaoRef = useRef<HTMLButtonElement>(null);
  const pagamentosPendentes = pagamentos.filter(p => !p.visualizadaEm);
  const itensVisiveis = itens.filter(n => !resolvidasLocal.has(chaveResolvida(n)));
  // Contador do sino = conversas pendentes + pagamentos por link ainda nao vistos
  const total = itensVisiveis.length + pagamentosPendentes.length;

  const calcularPosicao = useCallback(() => {
    const btn = botaoRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const largura = Math.min(LARGURA_PAINEL, window.innerWidth - MARGEM_TELA * 2);
    // Borda direita do painel alinhada com a do sino, sem passar das bordas da tela.
    const left = Math.max(MARGEM_TELA, Math.min(r.right - largura, window.innerWidth - largura - MARGEM_TELA));
    const top = r.bottom + 8;
    setPos({ top, left, width: largura, maxHeight: Math.max(160, window.innerHeight - top - MARGEM_TELA) });
  }, []);

  useLayoutEffect(() => { if (aberto) calcularPosicao(); }, [aberto, calcularPosicao]);

  useEffect(() => {
    if (!aberto) return;
    const aoTeclar = (e: KeyboardEvent) => { if (e.key === 'Escape') setAberto(false); };
    window.addEventListener('resize', calcularPosicao);
    window.addEventListener('keydown', aoTeclar);
    return () => {
      window.removeEventListener('resize', calcularPosicao);
      window.removeEventListener('keydown', aoTeclar);
    };
  }, [aberto, calcularPosicao]);

  if (total === 0) return null;

  const handleResolverItem = async (e: React.MouseEvent, n: NotificacaoPendente) => {
    e.stopPropagation();
    if (resolvendoPhones.has(n.phone)) return;
    setResolvendoPhones(prev => new Set(prev).add(n.phone));
    try {
      const ok = await resolverConversaPorTelefone(n.phone, { leadId: n.leadId, ateMensagemEm: n.lastMessageAt });
      if (!ok) {
        showAlert('Não foi possível marcar como resolvido. A notificação continua pendente.');
        return;
      }
      setResolvidasLocal(prev => new Set(prev).add(chaveResolvida(n)));
      onResolver?.(n);
    } catch (err) {
      console.error('Erro ao resolver notificacao pelo sino:', err);
      showAlert('Não foi possível marcar como resolvido. A notificação continua pendente.');
    } finally {
      setResolvendoPhones(prev => {
        const next = new Set(prev);
        next.delete(n.phone);
        return next;
      });
    }
  };

  const handleResolverTodas = async () => {
    if (total === 0 || resolvendoTodas) return;
    const ok = window.confirm(`Marcar todas as ${total} notificações pendentes como resolvidas?`);
    if (!ok) return;
    setResolvendoTodas(true);
    try {
      // So as conversas que ESTE usuario ve no sino (permissao de grupos preservada), cada uma ate a mensagem vista.
      let falhas = 0;
      const resolvidas: string[] = [];
      for (const n of itensVisiveis) {
        const salvou = await resolverConversaPorTelefone(n.phone, { leadId: n.leadId, ateMensagemEm: n.lastMessageAt });
        if (salvou) resolvidas.push(chaveResolvida(n)); else falhas++;
      }
      if (resolvidas.length) setResolvidasLocal(prev => new Set([...prev, ...resolvidas]));

      onMarcarTodosPagamentos?.();
      if (falhas > 0) {
        showAlert(`Não foi possível resolver ${falhas} notificação(ões). Elas continuam pendentes.`);
      } else {
        setAberto(false);
      }
    } catch (err) {
      console.error('Erro ao resolver todas as notificacoes:', err);
      showAlert('Não foi possível resolver todas as notificações.');
    } finally {
      setResolvendoTodas(false);
    }
  };

  return (
    <div className="relative">
      <button
        ref={botaoRef}
        type="button"
        onClick={() => setAberto(v => !v)}
        aria-haspopup="dialog"
        aria-expanded={aberto}
        title={total > 0 ? `${total} notificaç${total > 1 ? 'ões pendentes' : 'ão pendente'}` : 'Nenhuma notificação pendente'}
        className="relative p-3 text-white/70 hover:bg-white/10 rounded-xl transition-colors cursor-pointer border-0 bg-transparent"
      >
        {total > 0 ? <BellRing size={20} className="text-amber-300" /> : <Bell size={20} />}
        {total > 0 && (
          <span className="absolute top-1 right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-black flex items-center justify-center">
            {total > 99 ? '99+' : total}
          </span>
        )}
      </button>

      {aberto && pos && createPortal(
        <>
          <div className="fixed inset-0 z-[310]" onClick={() => setAberto(false)} />
          <div
            role="dialog"
            aria-label="Notificações"
            style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}
            className="fixed z-[311] flex flex-col overflow-hidden bg-[#1a2333]/95 border border-white/10 rounded-2xl shadow-2xl backdrop-blur-md"
          >
            <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10">
              <div className="min-w-0">
                <p className="text-[11px] font-black uppercase tracking-wider text-white">Notificações</p>
                <p className="text-[10px] text-white/40">Clique na mensagem para abrir ou em Resolver para concluir.</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {total > 0 && (
                  <button
                    type="button"
                    onClick={handleResolverTodas}
                    disabled={resolvendoTodas}
                    className="text-[10px] font-bold text-amber-300/90 hover:text-amber-200 hover:underline px-1.5 py-0.5 rounded cursor-pointer disabled:opacity-50"
                    title="Marcar todas as notificações como resolvidas"
                  >
                    {resolvendoTodas ? 'Resolvendo...' : 'Resolver todas'}
                  </button>
                )}
                <span className="shrink-0 px-2 h-5 rounded-full bg-rose-500 text-white text-[10px] font-black flex items-center justify-center whitespace-nowrap">
                  {total > 0 ? `${total} pendente${total > 1 ? 's' : ''}` : 'Nenhuma'}
                </span>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain custom-scrollbar divide-y divide-white/5">
              {total === 0 ? (
                <p className="px-4 py-8 text-center text-xs text-white/40">Nenhuma notificação pendente.</p>
              ) : (
                <>
                {pagamentosPendentes.map(p => (
                  <div
                    key={`pagamento-${p.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => { setAberto(false); onAbrirPagamento?.(p); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { setAberto(false); onAbrirPagamento?.(p); } }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-3 hover:bg-white/5 transition-colors group cursor-pointer"
                  >
                    <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 border bg-emerald-500/20 text-emerald-300 border-emerald-500/30">
                      <BadgeDollarSign size={20} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 text-xs font-black text-white break-words group-hover:text-primary-300 transition-colors">{tituloDoPagamento(p)}</p>
                        <span className="text-[10px] text-white/40 shrink-0 tabular-nums">{formatarHoraNotificacao(p.criadoEm)}</span>
                      </div>
                      <p className="text-[11px] text-white/60 truncate mt-0.5">Cliente: {p.clienteNome}</p>
                      <p className="text-[11px] text-white/60 mt-0.5">Pedido: {numeroDoPedido(p.saleId)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onDispensarPagamento?.(p); }}
                      title="Tirar do sino sem abrir a nota"
                      className="shrink-0 p-2 sm:px-2.5 sm:py-1.5 rounded-xl text-emerald-400 hover:text-white bg-emerald-500/10 hover:bg-emerald-500/30 border border-emerald-500/20 active:scale-95 transition-all flex items-center gap-1 cursor-pointer"
                    >
                      <Check size={13} className="stroke-[3]" />
                      <span className="hidden sm:inline text-[9.5px] font-bold uppercase tracking-wider">Ok</span>
                    </button>
                  </div>
                ))}
                {itensVisiveis.map(n => {
                  const nome = nomeDaNotificacao(n);
                  const hora = formatarHoraNotificacao(n.lastMessageAt);
                  const estaResolvendo = resolvendoPhones.has(n.phone);
                  return (
                    <div
                      key={n.phone}
                      className="w-full flex items-center gap-2.5 px-3.5 py-3 hover:bg-white/5 transition-colors group cursor-pointer"
                      onClick={() => { setAberto(false); onAbrir(n); }}
                    >
                      <FotoNotificacao
                        url={n.photoUrl}
                        className="w-10 h-10 rounded-full object-cover shrink-0"
                        fallback={<AvatarSemFoto n={n} />}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="min-w-0 text-xs font-black text-white truncate group-hover:text-primary-300 transition-colors">{nome}</p>
                          {hora && <span className="text-[10px] text-white/40 shrink-0 tabular-nums">{hora}</span>}
                        </div>
                        {n.isGroup && n.senderName && <p className="text-[10px] text-primary-300 truncate">{n.senderName}</p>}
                        {n.messageCount > 1 && (
                          <p className="text-[10px] font-bold text-amber-300 mt-0.5">{n.messageCount} mensagens pendentes</p>
                        )}
                        <p className="text-[11px] text-white/60 line-clamp-2 break-words mt-0.5">{n.lastMessageText || 'Nova mensagem'}</p>
                      </div>

                      {/* Botão de Ação Direta: Marcar como Resolvido */}
                      <button
                        type="button"
                        onClick={(e) => handleResolverItem(e, n)}
                        disabled={estaResolvendo}
                        title="Marcar como resolvido e retirar do sino"
                        className="shrink-0 p-2 sm:px-2.5 sm:py-1.5 rounded-xl text-emerald-400 hover:text-white bg-emerald-500/10 hover:bg-emerald-500/30 border border-emerald-500/20 active:scale-95 transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Check size={13} className="stroke-[3]" />
                        <span className="hidden sm:inline text-[9.5px] font-bold uppercase tracking-wider">
                          {estaResolvendo ? '...' : 'Resolver'}
                        </span>
                      </button>
                    </div>
                  );
                })}
                </>
              )}
            </div>
          </div>
        </>,
        document.body
      )}
    </div>
  );
};
