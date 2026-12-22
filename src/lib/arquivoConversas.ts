// Excluir conversa (manual) com BACKUP recuperável.
// As mensagens saem do CRM (crm_messages) mas antes são copiadas, inteiras, para a tabela
// crm_conversas_arquivadas (uma linha por exclusão, com todas as mensagens em JSON).
// "Recuperar" devolve as mensagens para o CRM. Não existe exclusão automática.
import { supabase } from '../supabase';
import { variantesTelefoneBR } from './phone';

const COMPANY_ID = 'rafa-arts';

export interface ConversaArquivada {
  id: string;
  phone: string;
  leadId: string | null;
  leadNome: string | null;
  total: number;
  arquivadoEm: string;
  arquivadoPor: string | null;
  restauradoEm: string | null;
}

const variantes = (phone: string) => {
  const v = new Set<string>(variantesTelefoneBR(phone));
  const bruto = String(phone || '').trim();
  if (bruto) v.add(bruto);
  const dig = bruto.replace(/\D/g, '');
  if (dig) v.add(dig);
  return [...v];
};

async function buscarMensagens(phone: string): Promise<any[]> {
  const todas: any[] = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await supabase.from('crm_messages').select('*')
      .eq('company_id', COMPANY_ID).in('phone', variantes(phone))
      .order('created_at', { ascending: true }).range(de, de + 999);
    if (error) throw error;
    todas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return todas;
}

/** Copia a conversa para o backup e só então apaga do CRM. Devolve quantas mensagens saíram. */
export async function excluirConversaComBackup(opts: { phone: string; leadId?: string | null; leadNome?: string | null; usuario?: string | null }): Promise<number> {
  const mensagens = await buscarMensagens(opts.phone);
  if (!mensagens.length) return 0;
  const { data: backup, error: erroBackup } = await supabase.from('crm_conversas_arquivadas').insert({
    company_id: COMPANY_ID,
    phone: String(opts.phone).replace(/\D/g, '') || opts.phone,
    lead_id: opts.leadId || null,
    lead_nome: opts.leadNome || null,
    total: mensagens.length,
    mensagens,
    arquivado_por: opts.usuario || null,
  }).select('id').single();
  // Sem backup confirmado, NÃO apaga nada.
  if (erroBackup || !backup?.id) throw erroBackup || new Error('Não foi possível salvar o backup.');
  const ids = mensagens.map(m => m.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from('crm_messages').delete().in('id', ids.slice(i, i + 200));
    if (error) throw error;
  }
  return mensagens.length;
}

export async function listarConversasArquivadas(): Promise<ConversaArquivada[]> {
  const { data, error } = await supabase.from('crm_conversas_arquivadas')
    .select('id,phone,lead_id,lead_nome,total,arquivado_em,arquivado_por,restaurado_em')
    .eq('company_id', COMPANY_ID).order('arquivado_em', { ascending: false }).limit(300);
  if (error) throw error;
  return (data || []).map((r: any) => ({
    id: r.id, phone: r.phone, leadId: r.lead_id, leadNome: r.lead_nome, total: r.total,
    arquivadoEm: r.arquivado_em, arquivadoPor: r.arquivado_por, restauradoEm: r.restaurado_em,
  }));
}

/**
 * APAGAR CONVERSA — caminho ÚNICO de exclusão de conversa do CRM, usado pelo funil
 * (excluir lead, individual e em massa), pela lista da aba Conversas e pelo menu
 * "Opções" da conversa aberta. Apagar em qualquer uma dessas telas apaga em todas:
 *  1) resolve as notificações pendentes daquele telefone (sem alerta fantasma no sino);
 *  2) faz backup de TODAS as mensagens de crm_messages em crm_conversas_arquivadas e
 *     apaga de crm_messages (excluirConversaComBackup) — se o backup falhar, lança
 *     erro e NADA mais é apagado; o histórico fica recuperável em "Conversas excluídas";
 *  3) marca o lead como archived + status 'EXCLUIDO' — é esse status que tira o lead
 *     do funil (colunas e vista em lista) e da lista da aba Conversas, que filtram
 *     leads arquivados/EXCLUIDO ao carregar.
 * Vale pros 3 canais (WhatsApp, Instagram e Facebook): as conversas dos 3 vivem nas
 * mesmas tabelas e a chave é o `phone` do lead (no Instagram/Facebook, o PSID/IGSID,
 * que entra nas variantes como o próprio valor). NADA é apagado nos servidores do
 * WhatsApp/Meta — é exclusão só dentro do CRM. Se o cliente mandar mensagem nova
 * depois, o webhook/fluxo de retorno reativa o lead como ENTRADA e a conversa
 * recomeça do zero (o histórico antigo continua no backup, recuperável).
 * Devolve quantas mensagens saíram de crm_messages.
 */
export async function apagarConversaCompleta(opts: { leadId: string; phone?: string | null; leadNome?: string | null; usuario?: string | null }): Promise<number> {
  const phone = opts.phone ? String(opts.phone) : '';
  let totalMensagens = 0;
  if (phone) {
    // 1) Notificações pendentes daquele telefone (mesma regra que o excluir lead do
    // funil já usava): resolve pra não sobrar alerta de conversa que não existe mais.
    try {
      const raw = phone.trim();
      const clean = raw.replace(/\D/g, '');
      const ultimos8 = clean.slice(-8);
      const orClauses = [`phone.eq.${raw}`, `phone.eq.${clean}`];
      if (ultimos8 && ultimos8.length >= 6) {
        orClauses.push(`phone.ilike.%${ultimos8}%`);
      }
      await supabase
        .from('crm_notifications')
        .update({ status: 'resolved', resolved_at: new Date().toISOString(), resolved_by: 'lead_deleted' })
        .eq('company_id', COMPANY_ID)
        .or(orClauses.join(','))
        .eq('status', 'pending');
    } catch (errNotif) {
      console.warn('Erro ao resolver notificações na exclusão da conversa:', errNotif);
    }
    // 2) Mensagens: backup + exclusão de crm_messages (lança erro se o backup falhar).
    totalMensagens = await excluirConversaComBackup({ phone, leadId: opts.leadId, leadNome: opts.leadNome, usuario: opts.usuario });
  }
  // 3) Lead fora de todas as listas (funil, vista em lista e aba Conversas).
  const { error } = await supabase.from('leads').update({ archived: true, status: 'EXCLUIDO', updated_at: new Date().toISOString() }).eq('id', opts.leadId);
  if (error) throw error;
  return totalMensagens;
}

/** Devolve as mensagens do backup para o CRM (as que já existirem não duplicam). */
export async function recuperarConversa(id: string): Promise<number> {
  const { data, error } = await supabase.from('crm_conversas_arquivadas').select('mensagens').eq('id', id).single();
  if (error) throw error;
  const mensagens: any[] = Array.isArray(data?.mensagens) ? data.mensagens : [];
  for (let i = 0; i < mensagens.length; i += 200) {
    const { error: e } = await supabase.from('crm_messages').upsert(mensagens.slice(i, i + 200), { onConflict: 'id', ignoreDuplicates: true });
    if (e) throw e;
  }
  await supabase.from('crm_conversas_arquivadas').update({ restaurado_em: new Date().toISOString() }).eq('id', id);
  return mensagens.length;
}
