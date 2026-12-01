// "Fechar conversa" no chat — o servidor faz o trabalho (api/_lib/conversa.js): para o bot que estiver
// rodando, marca a conversa como fechada e tira da fila de "esperando". O lead fica na etapa em que está.
// A próxima mensagem do cliente conta como conversa nova.
import { supabase } from '../supabase';
import { variantesTelefoneBR } from './phone';

const variantes = (phone?: string | null) => {
  const d = String(phone || '').replace(/\D/g, '');
  return d ? [...new Set([d, ...variantesTelefoneBR(d)].map(v => String(v).replace(/\D/g, '')).filter(Boolean))] : [];
};

/** Data em que a conversa foi fechada (ou null se está aberta). A marca some quando o cliente escreve de novo. */
export async function lerConversaFechada(phone?: string | null): Promise<string | null> {
  const vs = variantes(phone);
  if (!vs.length) return null;
  const { data } = await supabase.from('robozinho_knowledge').select('campos')
    .eq('company_id', 'rafa-arts').eq('tipo', 'agente_estado').in('titulo', vs)
    .order('updated_at', { ascending: false }).limit(3);
  const fechada = (data || []).map((r: any) => r.campos?.conversaFechadaEm).find(Boolean);
  return fechada || null;
}

export async function fecharConversa(phone: string, userId?: string | null): Promise<void> {
  const resp = await fetch('/api/ai?rota=conversa-fechar', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
    body: JSON.stringify({ phone }),
  });
  if (!resp.ok) throw new Error((await resp.json().catch(() => ({})))?.error || 'Não foi possível fechar a conversa.');
}
