// Responder um STATUS (story) de um contato, igual ao WhatsApp: o visualizador pede, a conversa abre e mostra a
// caixa "Respondendo ao status" em cima do campo de mensagem; ao enviar, a mensagem vai citando o status.
// Funciona mesmo se a conversa ainda nao abriu quando o pedido sai (fica guardado por alguns segundos).
export type RespostaStatus = {
  id: string;                               // id do status (mensagem em status@broadcast)
  telefone: string;                         // digitos de quem postou
  nome: string;
  tipo: 'text' | 'image' | 'video' | 'audio';
  texto: string;                            // texto/legenda do status
};

export const EVENTO_RESPOSTA_STATUS = 'crm-responder-status';
const VALIDADE_MS = 20000;
let pendente: { r: RespostaStatus; em: number } | null = null;

const final8 = (t: string) => String(t || '').replace(/\D/g, '').slice(-8);
export const mesmoTelefone = (a: string, b: string) => !!final8(a) && final8(a) === final8(b);

/** O visualizador de status chama isto ao tocar em "Responder". */
export function pedirRespostaStatus(r: RespostaStatus) {
  pendente = { r, em: Date.now() };
  try { window.dispatchEvent(new CustomEvent(EVENTO_RESPOSTA_STATUS, { detail: r })); } catch { /* */ }
}

/** A conversa chama isto ao abrir (ou ao receber o evento): devolve o pedido desse telefone, uma unica vez. */
export function pegarRespostaPendente(telefone: string): RespostaStatus | null {
  if (!pendente) return null;
  if (Date.now() - pendente.em > VALIDADE_MS) { pendente = null; return null; }
  if (!mesmoTelefone(pendente.r.telefone, telefone)) return null;
  const r = pendente.r;
  pendente = null;
  return r;
}
