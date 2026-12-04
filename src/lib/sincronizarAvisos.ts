// Sincroniza AVISOS entre os aparelhos do MESMO usuario (PC, celular, outras abas): quando ele abre ou dispensa
// um aviso de ligacao/mensagem em um aparelho, os outros fecham o aviso, param o toque e retiram a notificacao
// do sistema. Usa Supabase Realtime Broadcast (nao grava nada no banco).
//
// IMPORTANTE: isto NAO resolve a notificacao do sino (crm_notifications). "Visualizar != resolver" continua valendo:
// so o botao "Marcar como resolvido" resolve -- e isso ja sincroniza sozinho pelo Realtime da tabela.
import { supabase } from '../supabase';
import { chaveDoContato } from './phone';
import { fecharMessageToasts } from './notify';

export type AvisoVisto = {
  tipo: 'ligacao' | 'mensagem';
  id?: string;      // ligacao: id da ligacao
  phone?: string;   // mensagem: telefone da conversa
  origem?: string;  // quem mandou (para o proprio aparelho ignorar o eco)
};

const ORIGEM = Math.random().toString(36).slice(2);
let canalAtual: any = null;

/** Escuta os avisos "visto" dos outros aparelhos do usuario. Devolve a funcao que encerra a escuta. */
export function iniciarSincronizacaoDeAvisos(userId: string, aoReceber: (aviso: AvisoVisto) => void): () => void {
  const canal = supabase.channel(`avisos-vistos-${userId}`, { config: { broadcast: { self: false } } });
  canal.on('broadcast', { event: 'aviso-visto' }, (msg: any) => {
    const aviso = msg?.payload as AvisoVisto | undefined;
    if (!aviso || aviso.origem === ORIGEM) return;
    aoReceber(aviso);
  }).subscribe();
  canalAtual = canal;
  return () => { supabase.removeChannel(canal); if (canalAtual === canal) canalAtual = null; };
}

/** Avisa os OUTROS aparelhos que este aviso ja foi visto/aberto/dispensado aqui. */
export function avisarVistoNosOutrosAparelhos(aviso: Omit<AvisoVisto, 'origem'>) {
  if (!canalAtual) return;
  try {
    Promise.resolve(canalAtual.send({ type: 'broadcast', event: 'aviso-visto', payload: { ...aviso, origem: ORIGEM } })).catch(() => { /* sem rede: o aviso some sozinho no tempo normal */ });
  } catch { /* */ }
}

/** Fecha notificacoes do SISTEMA (as de fora do CRM) da ligacao/conversa indicada. */
export async function fecharNotificacoesDoSistema(alvo: { tag?: string; phone?: string }) {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;
    const chave = alvo.phone ? chaveDoContato(alvo.phone) : '';
    const lista = await reg.getNotifications();
    lista.forEach(n => {
      const mesmaTag = !!alvo.tag && n.tag === alvo.tag;
      const mesmaConversa = !!chave && String(n.tag || '').startsWith('msg-') && chaveDoContato((n.data as any)?.phone || String(n.tag).slice(4)) === chave;
      if (mesmaTag || mesmaConversa) n.close();
    });
  } catch { /* */ }
}

/** Reacao de quem RECEBE o "visto": fecha o aviso na tela e a notificacao do sistema. */
export function aplicarAvisoVisto(aviso: AvisoVisto, fecharCartaoLigacao: (idLigacao: string) => void) {
  if (aviso.tipo === 'ligacao' && aviso.id) {
    fecharCartaoLigacao(aviso.id);
    fecharNotificacoesDoSistema({ tag: `ligacao-${aviso.id}` });
  } else if (aviso.tipo === 'mensagem' && aviso.phone) {
    const chave = chaveDoContato(aviso.phone);
    if (chave) fecharMessageToasts(key => key.startsWith('msg-') && chaveDoContato(key.slice(4)) === chave);
    fecharNotificacoesDoSistema({ phone: aviso.phone });
  }
}
