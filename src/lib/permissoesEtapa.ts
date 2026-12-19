// PERMISSÕES DE ETAPA DO FUNIL — regra ÚNICA, usada pelo Funil, pela aba Conversas, pelo
// balão de Mensagens do menu lateral e pelos AVISOS (sino de notificações, aviso na tela,
// notificação nativa do navegador, lembrete de 5 min e push com o CRM fechado).
//
// A configuração é a que já existe nas configurações do funil (modal "Privacidade da Etapa"):
// cada etapa de funnel_stages tem `visibilidade` ('todos' | 'admin_only' | 'restrito') e
// `allowed_users` (ids/nomes dos colaboradores liberados). Quem não pode ver a etapa não vê
// a coluna no funil — e, a partir desta regra, também não vê a CONVERSA dos leads que estão
// nela: nem na lista de Conversas, nem na busca, nem nos contadores, nem abrindo direto
// (notificação, balão de Mensagens, "abrir conversa" pelo telefone).
//
// Decisões de segurança:
// - Administrador/master vê tudo (mesma regra que o funil já usava).
// - Lead sem etapa, ou com etapa que não está no mapa, continua visível: a regra só esconde
//   quando a etapa é CONHECIDA e o usuário não está liberado nela.
// - Enquanto o mapa de etapas não carregou (null), nada é escondido por esta regra — quem
//   chama decide se espera o mapa (aberturas diretas esperam; a lista só pisca).

import { useEffect, useState } from 'react';
import { supabase } from '../supabase';

export type EtapaPermissao = {
  id: string;
  visibilidade?: string | null;
  allowed_users?: string[] | null;
};

export type UsuarioPermissao = {
  id?: string | null;
  name?: string | null;
  isAdmin?: boolean | null;
  role?: string | null;
} | null | undefined;

export const usuarioEhAdmin = (user: UsuarioPermissao): boolean =>
  !!user?.isAdmin || (user as any)?.role === 'admin' || (user as any)?.role === 'master';

/** true se o usuário pode ver esta etapa (e, portanto, as conversas dos leads nela). */
export function usuarioPodeVerEtapa(etapa: EtapaPermissao | null | undefined, user: UsuarioPermissao): boolean {
  if (!etapa) return true;
  if (usuarioEhAdmin(user)) return true;
  const visibilidade = (etapa as any).visibilidade || 'todos';
  if (visibilidade === 'todos') return true;
  if (visibilidade === 'admin_only') return false;
  if (visibilidade === 'restrito') {
    const allowed: any[] = Array.isArray((etapa as any).allowed_users)
      ? (etapa as any).allowed_users
      : Array.isArray((etapa as any).allowedUsers) ? (etapa as any).allowedUsers : [];
    if (!allowed.length) return false;
    return allowed.includes(user?.id) || allowed.includes(user?.name);
  }
  return true;
}

/**
 * true se a conversa deste lead pode aparecer para o usuário.
 * `mapa` = Map<stageId, EtapaPermissao> de TODAS as etapas (ver usePermissoesEtapas);
 * mapa null (ainda carregando) não esconde nada.
 */
export function leadEmEtapaPermitida(
  lead: { funnelStageId?: string | null; funnel_stage_id?: string | null } | null | undefined,
  mapa: Map<string, EtapaPermissao> | null,
  user: UsuarioPermissao,
): boolean {
  if (!lead || !mapa) return true;
  const stageId = (lead as any).funnelStageId || (lead as any).funnel_stage_id;
  if (!stageId) return true;
  const etapa = mapa.get(stageId);
  if (!etapa) return true;
  return usuarioPodeVerEtapa(etapa, user);
}

/** Baixa as permissões de TODAS as etapas do funil (qualquer funil) e monta o mapa por id.
 *  Cache de 60 s: avisos de mensagem nova consultam isto a cada mensagem que chega e a tabela
 *  é pequena/muda pouco. `forcar` ignora o cache (o hook ao vivo usa, pra refletir na hora
 *  uma mudança de permissão feita nas configurações do funil). */
let cacheMapa: { em: number; mapa: Map<string, EtapaPermissao> } | null = null;
const CACHE_MAPA_MS = 60 * 1000;
export async function carregarMapaPermissoesEtapas(forcar = false): Promise<Map<string, EtapaPermissao>> {
  if (!forcar && cacheMapa && Date.now() - cacheMapa.em < CACHE_MAPA_MS) return cacheMapa.mapa;
  const mapa = new Map<string, EtapaPermissao>();
  const { data, error } = await supabase.from('funnel_stages').select('id, visibilidade, allowed_users');
  if (error) {
    // Sem as permissões (rede/coluna): devolve o mapa vazio — nada é escondido e nada quebra.
    console.warn('[PERMISSOES-ETAPA] Falha ao carregar etapas (nada será escondido):', error);
    return mapa;
  }
  for (const row of (data || []) as any[]) {
    mapa.set(row.id, { id: row.id, visibilidade: row.visibilidade, allowed_users: row.allowed_users });
  }
  cacheMapa = { em: Date.now(), mapa };
  return mapa;
}

/**
 * A conversa deste lead/telefone pode ser MOSTRADA em avisos (sino, aviso na tela, notificação
 * nativa, lembrete) para o usuário? Acha o lead pelo id (preferido) ou pelo telefone e aplica
 * a regra da etapa dele. Lead não encontrado (ou sem etapa restrita) = liberado — a regra só
 * esconde quando a etapa é conhecida e o usuário não está liberado nela.
 */
export async function conversaLiberadaNosAvisos(
  leadId: string | null | undefined,
  phone: string | null | undefined,
  user: UsuarioPermissao,
): Promise<boolean> {
  if (usuarioEhAdmin(user)) return true;
  try {
    let lead: any = null;
    if (leadId) {
      const { data } = await supabase.from('leads').select('id, funnel_stage_id').eq('id', leadId).limit(1).maybeSingle();
      lead = data || null;
    }
    if (!lead && phone) {
      const tel = String(phone).replace(/\D/g, '');
      if (tel) {
        const { data } = await supabase.from('leads').select('id, funnel_stage_id').eq('company_id', 'rafa-arts').eq('phone', String(phone)).limit(1).maybeSingle();
        lead = data || null;
        if (!lead && tel.length >= 8) {
          const { data: porFinal } = await supabase.from('leads').select('id, funnel_stage_id').eq('company_id', 'rafa-arts').ilike('phone', `%${tel.slice(-8)}`).limit(1).maybeSingle();
          lead = porFinal || null;
        }
      }
    }
    if (!lead) return true;
    const mapa = await carregarMapaPermissoesEtapas();
    return leadEmEtapaPermitida(lead, mapa, user);
  } catch {
    return true; // erro de rede não pode calar TODOS os avisos; a lista de Conversas continua protegida
  }
}

/**
 * Mapa de permissões das etapas, ao vivo: carrega uma vez e recarrega quando qualquer
 * etapa muda no banco (tempo real em funnel_stages). Retorna null enquanto não carregou.
 */
export function usePermissoesEtapas(): Map<string, EtapaPermissao> | null {
  const [mapa, setMapa] = useState<Map<string, EtapaPermissao> | null>(null);
  useEffect(() => {
    let ativo = true;
    const carregar = () => carregarMapaPermissoesEtapas(true).then(m => { if (ativo) setMapa(m); }).catch(() => { if (ativo) setMapa(new Map()); });
    carregar();
    const canal = supabase.channel(`permissoes-etapas-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'funnel_stages' }, carregar)
      .subscribe();
    return () => { ativo = false; supabase.removeChannel(canal); };
  }, []);
  return mapa;
}
