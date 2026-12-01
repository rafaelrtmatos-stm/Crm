// Variáveis entre chaves dos bots — mesma lista de api/_lib/variaveis.js (lá é onde são trocadas de verdade).
export interface Variavel { chave: string; grupo: string; descricao: string; exemplo: string }

export const VARIAVEIS: Variavel[] = [
  { chave: 'nome', grupo: 'Cliente', descricao: 'Primeiro nome (WhatsApp)', exemplo: 'Ana' },
  { chave: 'nome_completo', grupo: 'Cliente', descricao: 'Nome completo (WhatsApp)', exemplo: 'Ana Souza' },
  { chave: 'nome_contato', grupo: 'Cliente', descricao: 'Nome salvo no CRM', exemplo: 'Ana Souza - Loja X' },
  { chave: 'telefone', grupo: 'Cliente', descricao: 'Telefone do cliente', exemplo: '(93) 99999-1234' },
  { chave: 'ultima_mensagem', grupo: 'Cliente', descricao: 'O que o cliente acabou de escrever', exemplo: 'quero um orçamento' },
  { chave: 'saudacao', grupo: 'Data e hora', descricao: 'Bom dia / Boa tarde / Boa noite', exemplo: 'Boa tarde' },
  { chave: 'data', grupo: 'Data e hora', descricao: 'Data de hoje', exemplo: '30/11/2026' },
  { chave: 'hora', grupo: 'Data e hora', descricao: 'Hora agora', exemplo: '14:35' },
  { chave: 'dia_semana', grupo: 'Data e hora', descricao: 'Dia da semana', exemplo: 'segunda-feira' },
  { chave: 'amanha', grupo: 'Data e hora', descricao: 'Data de amanhã', exemplo: '01/12/2026' },
  { chave: 'data_mais_3', grupo: 'Data e hora', descricao: 'Daqui a 3 dias úteis (troque o número)', exemplo: '03/12/2026' },
  { chave: 'atendente', grupo: 'Atendimento', descricao: 'Atendente responsável (ou quem iniciou o bot)', exemplo: 'Rafael' },
  { chave: 'empresa', grupo: 'Atendimento', descricao: 'Nome da empresa', exemplo: 'Rafa Arts Graphics' },
  { chave: 'whatsapp_empresa', grupo: 'Atendimento', descricao: 'WhatsApp da empresa', exemplo: '(93) 99211-2108' },
  { chave: 'horario_funcionamento', grupo: 'Atendimento', descricao: 'Horário de funcionamento', exemplo: 'Segunda: 8h30 às 12h | 14h às 18h30…' },
  { chave: 'endereco', grupo: 'Atendimento', descricao: 'Endereço da loja', exemplo: 'Avenida Maracanã, nº 287…' },
  { chave: 'etapa', grupo: 'Pedido', descricao: 'Etapa do funil', exemplo: 'Orçamento' },
  { chave: 'servico', grupo: 'Pedido', descricao: 'Resumo do pedido no card', exemplo: 'Banner 1x2 m' },
  { chave: 'valor', grupo: 'Pedido', descricao: 'Valor estimado', exemplo: 'R$ 150,00' },
  { chave: 'entrada_50', grupo: 'Pedido', descricao: 'Metade do valor (entrada)', exemplo: 'R$ 75,00' },
  { chave: 'protocolo', grupo: 'Gerados', descricao: 'Número de atendimento único', exemplo: 'RA-20261130-4821' },
  { chave: 'numero_aleatorio', grupo: 'Gerados', descricao: 'Número aleatório de 4 dígitos', exemplo: '7319' },
];

/** Troca as variáveis pelos exemplos (para a Pré-visualizar). */
export function variaveisComExemplo(texto: string, nome = 'Cliente'): string {
  const h = new Date().getHours();
  const extra: Record<string, string> = { nome, saudacao: h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite' };
  return String(texto || '')
    .replace(/\{data_mais_(\d{1,2})\}/g, '03/12/2026')
    .replace(/\{([a-z_0-9]+)\}/g, (m, k) => extra[k] ?? VARIAVEIS.find(v => v.chave === k)?.exemplo ?? m);
}
