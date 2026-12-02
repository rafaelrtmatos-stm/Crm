// Aba Sugestões — como as sugestões do chat são escritas (tamanho, quantidade, tom e o texto de cada botão)
// e se a IA consulta o que a loja respondeu recentemente em outras conversas.
// Salvo em robozinho_config.whatsapp_qr_integration.agente.sugestoes (lido em api/ai.js, rota suggest-reply).
import React, { useEffect, useState } from 'react';
import { MessageSquareText, Search, SlidersHorizontal, Undo2 } from 'lucide-react';
import { GlassCard, cn } from '../SharedUI';
import { LinhaToggle, TituloSecao, inputCls } from './ui';
import { useAgente } from './useAgente';
import { INSTRUCOES_ACAO_PADRAO, type AcaoSugestao, type TamanhoSugestao, type TomSugestao } from '../../lib/robozinhoAgente';

const Opcoes = <T extends string | number>({ valor, opcoes, onChange }: { valor: T; opcoes: { id: T; label: string; dica?: string }[]; onChange: (v: T) => void }) => (
  <div className="flex flex-wrap gap-1.5">
    {opcoes.map(o => (
      <button
        key={String(o.id)}
        type="button"
        onClick={() => onChange(o.id)}
        title={o.dica}
        className={cn(
          'px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors',
          valor === o.id ? 'bg-primary-500 text-slate-950 border-primary-500' : 'bg-white/5 text-white/60 border-white/10 hover:text-white hover:bg-white/10'
        )}
      >
        {o.label}
      </button>
    ))}
  </div>
);

const ACOES: { id: AcaoSugestao; label: string }[] = [
  { id: 'followup', label: 'Follow-up' },
  { id: 'quote', label: 'Orçamento' },
  { id: 'thanks', label: 'Agradecer' },
  { id: 'general', label: 'Geral' },
];

// Texto do botão: salva ao sair do campo (não a cada letra).
const CampoAcao = ({ acao, label, valor, onSalvar }: { key?: any; acao: AcaoSugestao; label: string; valor: string; onSalvar: (v: string) => void }) => {
  const [texto, setTexto] = useState(valor);
  useEffect(() => { setTexto(valor); }, [valor]);
  const personalizado = valor.trim().length > 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-black text-white">{label} <span className={cn('ml-1 text-[9px] font-bold uppercase tracking-wider', personalizado ? 'text-primary-300' : 'text-white/30')}>{personalizado ? 'personalizado' : 'padrão'}</span></p>
        {personalizado && (
          <button type="button" onClick={() => { setTexto(''); onSalvar(''); }} className="text-[10px] font-bold text-white/40 hover:text-white flex items-center gap-1">
            <Undo2 size={11} /> Voltar ao padrão
          </button>
        )}
      </div>
      <textarea
        value={texto}
        onChange={e => setTexto(e.target.value)}
        onBlur={() => { if (texto.trim() !== valor.trim()) onSalvar(texto.trim()); }}
        rows={2}
        placeholder={`Padrão: ${INSTRUCOES_ACAO_PADRAO[acao]}`}
        className={cn(inputCls, 'resize-y text-xs leading-relaxed')}
      />
    </div>
  );
};

export const SugestoesTab = () => {
  const { agente, atualizar } = useAgente();
  const s = agente.sugestoes;
  const mudar = (campos: Partial<typeof s>) => atualizar(a => ({ ...a, sugestoes: { ...a.sugestoes, ...campos } }));

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <TituloSecao icon={SlidersHorizontal} titulo="Como as sugestões são escritas" descricao="Vale para o botão Sugestões no chat. Muda na hora, para todos." />
        <GlassCard className="p-5 space-y-5">
          <div className="space-y-2">
            <p className="text-sm font-bold text-white">Tamanho</p>
            <Opcoes<TamanhoSugestao> valor={s.tamanho} onChange={v => mudar({ tamanho: v })} opcoes={[
              { id: 'curta', label: 'Curta', dica: '1 ou 2 frases' },
              { id: 'media', label: 'Média', dica: 'até 3 ou 4 frases' },
              { id: 'longa', label: 'Longa', dica: 'pode detalhar' },
            ]} />
            <p className="text-[10px] text-white/40">{s.tamanho === 'curta' ? 'Curta: 1 ou 2 frases, como quem digita rápido no WhatsApp.' : s.tamanho === 'media' ? 'Média: até 3 ou 4 frases, direto ao ponto.' : 'Longa: pode detalhar quando o assunto pedir.'}</p>
          </div>
          <div className="space-y-2 pt-4 border-t border-white/5">
            <p className="text-sm font-bold text-white">Quantas opções</p>
            <Opcoes<number> valor={s.quantidade} onChange={v => mudar({ quantidade: v as 1 | 2 | 3 })} opcoes={[
              { id: 1, label: '1 opção' }, { id: 2, label: '2 opções' }, { id: 3, label: '3 opções' },
            ]} />
          </div>
          <div className="space-y-2 pt-4 border-t border-white/5">
            <p className="text-sm font-bold text-white">Tom</p>
            <Opcoes<TomSugestao> valor={s.tom} onChange={v => mudar({ tom: v })} opcoes={[
              { id: 'informal', label: 'Informal' }, { id: 'equilibrado', label: 'Equilibrado' }, { id: 'formal', label: 'Formal' },
            ]} />
          </div>
        </GlassCard>
      </div>

      <div className="space-y-3">
        <TituloSecao icon={Search} titulo="Consultar outras conversas" />
        <GlassCard className="p-5">
          <LinhaToggle
            borda={false}
            titulo="Usar o que a loja respondeu recentemente"
            descricao="Antes de responder, a IA procura nas suas conversas dos últimos 60 dias o que vocês responderam sobre o mesmo assunto (ex.: tanque de moto) e segue o preço e o jeito que vocês praticam hoje. Vale para as sugestões e para o Agente de IA. Nunca usa nomes de outros clientes."
            ligado={agente.instrucoes.consultarRespostasRecentes}
            onChange={v => atualizar(a => ({ ...a, instrucoes: { ...a.instrucoes, consultarRespostasRecentes: v } }))}
          />
        </GlassCard>
      </div>

      <div className="space-y-3">
        <TituloSecao icon={MessageSquareText} titulo="O que cada botão pede" descricao="Escreva com suas palavras o que a sugestão deve fazer em cada botão. Em branco, usa o padrão (aparece em cinza)." />
        <GlassCard className="p-5 space-y-4">
          {ACOES.map(a => (
            <CampoAcao
              key={a.id}
              acao={a.id}
              label={a.label}
              valor={s.instrucoesAcao[a.id] || ''}
              onSalvar={v => atualizar(x => ({ ...x, sugestoes: { ...x.sugestoes, instrucoesAcao: { ...x.sugestoes.instrucoesAcao, [a.id]: v } } }))}
            />
          ))}
        </GlassCard>
      </div>
    </div>
  );
};
