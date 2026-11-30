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
