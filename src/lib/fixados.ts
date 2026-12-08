// Fixar conversa (topo da aba Conversas) e fixar mensagem (faixa no topo da conversa), como no WhatsApp.
// Fica em robozinho_knowledge e vale para todos os aparelhos e usuários do CRM (é o mesmo WhatsApp):
//   tipo 'conversas_fixadas', titulo 'lista'  -> campos { chaves: string[] }  (até 3, a mais recente primeiro)
//   tipo 'mensagem_fixada',  titulo <chave>   -> campos { messageId, waId, texto, autor, em }
// Mensagem fixada pelo celular também chega (api/whatsapp-webhook.js, pinInChatMessage).
import { supabase } from '../supabase';

const EMPRESA = 'rafa-arts';
export const LIMITE_FIXADAS = 3;

/** Chave da conversa: últimos 8 dígitos do telefone (contato) ou o id inteiro do grupo. */
export function chaveFixar(phone?: string | null): string {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length > 13 ? d : d.slice(-8);
}

async function linha(tipo: string, titulo: string) {
  const { data } = await supabase.from('robozinho_knowledge').select('id, campos')
    .eq('company_id', EMPRESA).eq('tipo', tipo).eq('titulo', titulo).limit(1).maybeSingle();
  return data as { id: string; campos: any } | null;
}
async function gravar(tipo: string, titulo: string, campos: any) {
  const atual = await linha(tipo, titulo);
  if (atual?.id) {
    const { error } = await supabase.from('robozinho_knowledge').update({ campos, updated_at: new Date().toISOString() }).eq('id', atual.id);
    if (error) throw error;
  } else {
    const { error } = await supabase.from('robozinho_knowledge').insert({ company_id: EMPRESA, tipo, status: 'approved', titulo, conteudo: '', campos });
    if (error) throw error;
  }
}

export async function lerConversasFixadas(): Promise<string[]> {
  const l = await linha('conversas_fixadas', 'lista');
  return Array.isArray(l?.campos?.chaves) ? l!.campos.chaves.map(String) : [];
}

/** Fixa/desafixa. Devolve a lista nova. Erro com mensagem se já tiver 3 fixadas. */
export async function definirConversaFixada(phone: string, fixar: boolean): Promise<string[]> {
  const chave = chaveFixar(phone);
  const atuais = await lerConversasFixadas();
  let nova = atuais.filter((c) => c !== chave);
  if (fixar) {
    if (nova.length >= LIMITE_FIXADAS) throw new Error(`Você só pode fixar ${LIMITE_FIXADAS} conversas.`);
    nova = [chave, ...nova];
  }
  await gravar('conversas_fixadas', 'lista', { chaves: nova });
  return nova;
}

export interface MensagemFixada { messageId?: string | null; waId?: string | null; texto: string; autor?: string; em: string }

export async function lerMensagemFixada(phone: string): Promise<MensagemFixada | null> {
  const l = await linha('mensagem_fixada', chaveFixar(phone));
  const c = l?.campos;
  return c && (c.messageId || c.waId) ? c : null;
}

export async function definirMensagemFixada(phone: string, m: MensagemFixada | null) {
  await gravar('mensagem_fixada', chaveFixar(phone), m || {});
}
