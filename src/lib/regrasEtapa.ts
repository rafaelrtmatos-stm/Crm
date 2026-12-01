// Regras das etapas do funil (como os gatilhos de etapa do Kommo). Quem executa é o servidor
// (api/_lib/regras-etapa.js); aqui ficam o formato e o "aviso" para rodar na hora.
import { useEffect } from 'react';
import { supabase } from '../supabase';

export type QuandoRegra = 'mover' | 'criar';
export type AcaoRegra =
  | { tipo: 'iniciar_bot'; botId: string; botNome?: string }
  | { tipo: 'fechar_conversa' }
  | { tipo: 'criar_tarefa'; titulo: string; prazoHoras?: number }
  | { tipo: 'concluir_tarefas' }
  | { tipo: 'tag_add' | 'tag_remove'; valor: string }
  | { tipo: 'responsavel'; userId: string; userNome?: string }
  | { tipo: 'mensagem'; texto: string; rapida?: { id: string; titulo?: string } | null };
export type RegraEtapa = { id: string; ativa: boolean; quando: QuandoRegra[]; acao: AcaoRegra };

export const ACOES_REGRA: { tipo: AcaoRegra['tipo']; nome: string; dica: string }[] = [
  { tipo: 'iniciar_bot', nome: 'Iniciar bot', dica: 'Roda o bot escolhido na conversa (mesmo se ele estiver desligado)' },
  { tipo: 'mensagem', nome: 'Enviar mensagem', dica: 'Texto ou mensagem rápida no WhatsApp; aceita {variáveis}' },
  { tipo: 'fechar_conversa', nome: 'Fechar conversa', dica: 'O lead fica na etapa; a próxima mensagem é conversa nova' },
  { tipo: 'criar_tarefa', nome: 'Criar tarefa', dica: 'Tarefa no lead, com prazo opcional' },
  { tipo: 'concluir_tarefas', nome: 'Concluir tarefas', dica: 'Conclui as tarefas abertas do lead' },
  { tipo: 'tag_add', nome: 'Adicionar etiqueta', dica: 'Separe várias por vírgula' },
  { tipo: 'tag_remove', nome: 'Tirar etiqueta', dica: 'Separe várias por vírgula' },
  { tipo: 'responsavel', nome: 'Mudar responsável', dica: 'Passa o lead para outro usuário' },
];

export const novaRegra = (): RegraEtapa => ({
  id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
  ativa: true, quando: ['mover', 'criar'], acao: { tipo: 'fechar_conversa' },
});

export function acaoPadrao(tipo: AcaoRegra['tipo']): AcaoRegra {
  switch (tipo) {
    case 'iniciar_bot': return { tipo, botId: '' };
    case 'criar_tarefa': return { tipo, titulo: 'Fazer contato com o lead' };
    case 'tag_add': case 'tag_remove': return { tipo, valor: '' };
    case 'responsavel': return { tipo, userId: '' };
    case 'mensagem': return { tipo, texto: '' };
    default: return { tipo } as AcaoRegra;
  }
}

export function resumoRegra(r: RegraEtapa): string {
  const q = r.quando.length === 2 ? 'Movido ou criado' : r.quando[0] === 'criar' ? 'Criado nesta etapa' : 'Movido para esta etapa';
  const a = r.acao as any;
  const nome = ACOES_REGRA.find(x => x.tipo === a.tipo)?.nome || a.tipo;
  const det = a.tipo === 'iniciar_bot' ? a.botNome : a.tipo === 'criar_tarefa' ? a.titulo : (a.tipo === 'tag_add' || a.tipo === 'tag_remove') ? a.valor
    : a.tipo === 'responsavel' ? a.userNome : a.tipo === 'mensagem' ? (a.rapida?.titulo ? `⚡ ${a.rapida.titulo}` : String(a.texto || '').slice(0, 40)) : '';
  return `${q} → ${nome}${det ? `: ${det}` : ''}`;
}

// Quando o banco anota um evento de etapa (lead movido/criado numa etapa com regra), o CRM aberto pede
// pro servidor rodar na hora — senão o cron roda em até 1 minuto. Vários PCs abertos não duplicam:
// o servidor reserva cada evento antes de executar.
export function useDispararRegrasEtapa(userId?: string | null) {
  useEffect(() => {
    if (!userId) return;
    let espera: ReturnType<typeof setTimeout> | null = null;
    const disparar = () => {
      if (espera) return;
      espera = setTimeout(() => {
        espera = null;
        fetch('/api/ai?rota=regras-etapa', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId } }).catch(() => {});
      }, 400);
    };
    const canal = supabase.channel(`etapa-eventos-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'etapa_eventos' }, disparar)
      .subscribe();
    return () => { if (espera) clearTimeout(espera); supabase.removeChannel(canal); };
  }, [userId]);
}
