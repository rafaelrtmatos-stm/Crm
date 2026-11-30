// Aba Instruções — partes novas: opções gerais e regras com título.
// (Script positivo/negativo continuam no RobozinhoRafaModule.tsx.)
import React from 'react';
import { ListChecks, SlidersHorizontal } from 'lucide-react';
import { GlassCard } from '../SharedUI';
import { ListaConhecimento, LinhaToggle, TituloSecao } from './ui';
import { useAgente } from './useAgente';

export const InstrucoesExtras = ({ userName }: { userName?: string }) => {
  const { agente, atualizar } = useAgente();
  const set = (campo: keyof typeof agente.instrucoes) => (v: boolean) =>
    atualizar(a => ({ ...a, instrucoes: { ...a.instrucoes, [campo]: v } }));

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <TituloSecao icon={SlidersHorizontal} titulo="Opções" descricao="Valem para as sugestões do chat e para a resposta automática." />
        <GlassCard className="p-5 space-y-4">
          <LinhaToggle borda={false} titulo="Usar emojis quando adequado" ligado={agente.instrucoes.usarEmojis} onChange={set('usarEmojis')} />
          <LinhaToggle titulo="Compartilhar preços quando adequado"
            descricao="Desligado: o Robozinho não fala valores e diz que a equipe vai passar o orçamento."
            ligado={agente.instrucoes.compartilharPrecos} onChange={set('compartilharPrecos')} />
          <LinhaToggle titulo="Enviar mensagem de acompanhamento após 23 horas"
            descricao="Só funciona com a resposta automática ligada. Se o cliente parar de responder, o Robozinho manda um lembrete (uma vez), antes de fechar a janela de 24h do WhatsApp."
            ligado={agente.instrucoes.acompanhamento23h} onChange={set('acompanhamento23h')} />
        </GlassCard>
      </div>
      <ListaConhecimento
        tipo="regra" icon={ListChecks} titulo="Regras" autor={userName}
        descricao="Regras específicas que o Robozinho deve seguir sempre (ex: como tratar urgência, envelopamento, arte)."
        rotuloTitulo="Nome da regra" rotuloConteudo="O que o Robozinho deve fazer"
        placeholderTitulo="REGRA DE URGÊNCIA"
        placeholderConteudo="Quando o cliente pedir para hoje, nunca confirme o prazo. Diga que vai verificar com a produção e avise a equipe."
        vazio="Nenhuma regra ainda. Clique em Adicionar."
      />
    </div>
  );
};
