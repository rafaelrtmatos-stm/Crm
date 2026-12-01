// Fios do editor de bots, no estilo "joelho de encanamento": só horizontal e vertical, com curvas
// suaves de 90°. Cada fio tem a sua cor (paleta abaixo).
// Fio que VOLTA (destino à esquerda ou na mesma coluna) dá a volta POR FORA de todos os cards:
// desce, vai para a esquerda por baixo, sobe pelo lado de fora, passa por cima, desce e engata
// pela entrada da esquerda do card de destino (a mesma dos outros fios). Assim nunca parece que um card está solto.
import React from 'react';
import { BaseEdge, getSmoothStepPath, Position, type EdgeProps } from '@xyflow/react';
import { MessageCircle, Heart, Pause, Sparkles, Split, BadgeCheck, Zap, Bot, Square, type LucideIcon } from 'lucide-react';
import type { TipoPasso } from '../../lib/bots';

// Cores bem diferentes entre si, para dar para seguir cada fio com o olho.
export const CORES_FIO = ['#38bdf8', '#f472b6', '#fbbf24', '#a78bfa', '#f97316', '#a3e635', '#fb7185', '#22d3ee', '#e879f9', '#ffffff'];

export const ICONE_PASSO: Record<TipoPasso, LucideIcon> = {
  mensagem: MessageCircle, reacao: Heart, pausa: Pause, condicao_ia: Sparkles, condicao: Split,
  validacao: BadgeCheck, acao: Zap, iniciar_bot: Bot, fim: Square,
};

export const GRUPOS_MENU: { titulo: string; tipos: { tipo: TipoPasso; dica: string }[] }[] = [
  { titulo: 'Mensagens', tipos: [
    { tipo: 'mensagem', dica: 'Texto, foto, áudio, vídeo ou mensagem rápida' },
    { tipo: 'reacao', dica: 'Reage à mensagem do cliente' },
  ] },
  { titulo: 'Lógica', tipos: [
    { tipo: 'pausa', dica: 'Espera tempo, resposta ou horário' },
    { tipo: 'condicao_ia', dica: 'A IA lê a resposta e escolhe o caminho' },
    { tipo: 'condicao', dica: 'Caminho pelo que o cliente escreveu' },
    { tipo: 'validacao', dica: 'Confere telefone, e-mail, CPF…' },
  ] },
  { titulo: 'CRM', tipos: [
    { tipo: 'acao', dica: 'Etiqueta ou etapa do funil' },
    { tipo: 'iniciar_bot', dica: 'Passa a conversa para outro bot' },
    { tipo: 'fim', dica: 'O bot termina aqui' },
  ] },
];

/** Círculo colorido com o ícone do tipo de passo (menu e topo dos cards). */
export const IconePasso = ({ tipo, cor, tamanho = 22 }: { tipo: TipoPasso; cor: string; tamanho?: number }) => {
  const I = ICONE_PASSO[tipo];
  return (
    <span className="rounded-full flex items-center justify-center shrink-0" style={{ background: cor, width: tamanho, height: tamanho }}>
      <I size={Math.round(tamanho * 0.58)} className="text-slate-950" strokeWidth={2.4} />
    </span>
  );
};

/** Caminho com cantos arredondados passando pelos pontos (só retas horizontais/verticais). */
function caminhoArredondado(pts: { x: number; y: number }[], raio = 16): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const r = Math.min(raio, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const p1 = { x: b.x - Math.sign(b.x - a.x) * r, y: b.y - Math.sign(b.y - a.y) * r };
    const p2 = { x: b.x + Math.sign(c.x - b.x) * r, y: b.y + Math.sign(c.y - b.y) * r };
    d += ` L ${p1.x} ${p1.y} Q ${b.x} ${b.y} ${p2.x} ${p2.y}`;
  }
  const f = pts[pts.length - 1];
  return `${d} L ${f.x} ${f.y}`;
}

export type DadosFio = {
  cor: string;
  fora?: boolean;                      // volta por fora dos cards
  limites?: { minX: number; maxX: number; minY: number; maxY: number };
  faixa?: number;                      // separa vários fios de volta (um não fica em cima do outro)
  destaque?: boolean;
  apagado?: boolean;
};

export const FioBot = ({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd }: EdgeProps) => {
  const d = (data || {}) as DadosFio;
  let caminho: string;
  if (d.fora && d.limites) {
    const folga = 46 + (d.faixa || 0) * 14;
    const baixo = d.limites.maxY + folga;
    const esquerda = d.limites.minX - folga;
    const cima = d.limites.minY - folga;
    caminho = caminhoArredondado([
      { x: sourceX, y: sourceY },
      { x: sourceX + 50 + (d.faixa || 0) * 8, y: sourceY },
      { x: sourceX + 50 + (d.faixa || 0) * 8, y: baixo },
      { x: esquerda, y: baixo },
      { x: esquerda, y: cima },
      // engata sempre pelo lado ESQUERDO do card (mesma entrada dos outros fios)
      { x: targetX - 30 - (d.faixa || 0) * 6, y: cima },
      { x: targetX - 30 - (d.faixa || 0) * 6, y: targetY },
      { x: targetX, y: targetY },
    ], 18);
  } else {
    [caminho] = getSmoothStepPath({
      sourceX, sourceY, targetX, targetY,
      sourcePosition: sourcePosition || Position.Right, targetPosition: targetPosition || Position.Left,
      borderRadius: 16, offset: 24,
    });
  }
  return (
    <BaseEdge id={id} path={caminho} markerEnd={markerEnd} interactionWidth={22}
      style={{ stroke: d.cor, strokeWidth: d.destaque ? 4 : 2.5, opacity: d.apagado ? 0.18 : 1, transition: 'opacity .2s, stroke-width .2s' }} />
  );
};

