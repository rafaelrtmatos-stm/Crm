// "Abrir a conversa já na aba Tarefas": quem pede (toque na notificação da tarefa, clique na tarefa em
// Serviços/Agenda) grava o pedido aqui; o chat (ChatPanel em Modules.tsx), quando abre a conversa
// daquele telefone, abre o painel do contato na aba Tarefas e destaca a tarefa.
const CHAVE = 'crm_abrir_tarefa';
export const EVENTO_ABRIR_TAREFA = 'crm-abrir-tarefa';

export interface PedidoTarefa { final8: string; agendamentoId: string | null; em: number }

export function pedirAbrirTarefa(telefone: string | null | undefined, agendamentoId?: string | null) {
  const final8 = String(telefone || '').replace(/\D/g, '').slice(-8);
  if (!final8) return;
  const pedido: PedidoTarefa = { final8, agendamentoId: agendamentoId || null, em: Date.now() };
  try { localStorage.setItem(CHAVE, JSON.stringify(pedido)); } catch { /* sem localStorage: só o evento */ }
  window.dispatchEvent(new CustomEvent(EVENTO_ABRIR_TAREFA, { detail: pedido }));
}

/** Devolve (e apaga) o pedido para este telefone, se for recente (2 min). */
export function pegarPedidoTarefa(telefone: string | null | undefined): PedidoTarefa | null {
  const final8 = String(telefone || '').replace(/\D/g, '').slice(-8);
  if (!final8) return null;
  try {
    const p = JSON.parse(localStorage.getItem(CHAVE) || 'null') as PedidoTarefa | null;
    if (!p || p.final8 !== final8 || Date.now() - p.em > 2 * 60000) return null;
    localStorage.removeItem(CHAVE);
    return p;
  } catch { return null; }
}
