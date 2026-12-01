// Importa um Salesbot exportado do Kommo (.json) para o formato de bot do CRM.
// O que vem: textos, esperas (tempo, resposta, horário), Condição de IA, condições, etiquetas e o desenho.
// O que NÃO vem: fotos/áudios/vídeos (ficam guardados no Kommo; o JSON só traz um código) — o bloco fica
// marcado pra você enviar o arquivo de novo. Blocos sem equivalente no CRM (tarefa, responsável, campo,
// inscrição Meta, mudar etapa do Kommo...) são pulados e o fluxo segue para o passo seguinte.

import { Passo, Bot } from './bots';

type Q = { handler: string; params: any };

const TIPO_MIDIA: Record<string, 'imagem' | 'audio' | 'video' | 'arquivo'> = { picture: 'imagem', voice: 'audio', audio: 'audio', video: 'video', file: 'arquivo', document: 'arquivo' };

export function importarKommo(json: any): Omit<Bot, 'id' | 'lancados' | 'concluidos'> & { avisos: string[] } {
  const modelo = json?.model || json;
  const texto = typeof modelo?.text === 'string' ? JSON.parse(modelo.text) : modelo?.text;
  if (!texto || typeof texto !== 'object') throw new Error('Arquivo não parece um bot exportado do Kommo.');
  const posicoes: any[] = typeof modelo.positions === 'string' ? JSON.parse(modelo.positions) : (modelo.positions || []);
  const posPorStep: Record<string, { x: number; y: number }> = {};
  posicoes.forEach(p => { if (p.step !== undefined && p.step >= 0) posPorStep[String(p.step)] = { x: Math.round(p.x * 0.55), y: Math.round(p.y * 0.55) }; });

  const avisos: string[] = [];
  const passos: Passo[] = [];
  const alias: Record<string, string | null> = {}; // passo pulado -> para onde ele ia
  const id = (step: any) => `k${step}`;
  const destino = (h?: Q | null): string | null => {
    if (!h || h.handler !== 'goto') return null;
    return h.params?.type === 'finish' ? null : id(h.params?.step);
  };

  for (const [step, bloco] of Object.entries<any>(texto)) {
    if (step === 'conversation' || !bloco || bloco.finish) continue;
    const q: Q[] = Array.isArray(bloco.question) ? bloco.question : [];
    const pos = posPorStep[step] || { x: passos.length * 300, y: 0 };
    const gotoFinal = destino(q.find(h => h.handler === 'goto'));
    const principal = q.find(h => h.handler !== 'goto');
    const meuId = id(step);
    if (!principal) { alias[meuId] = gotoFinal; continue; }
    const pr = principal.params || {};

    switch (principal.handler) {
      case 'send_message': {
        const anexo = Array.isArray(pr.attachments) ? pr.attachments[0] : null;
        const dados: any = { texto: pr.text || '' };
        if (anexo) {
          dados.midiaPendente = TIPO_MIDIA[anexo.type] || 'arquivo';
          // ID do arquivo no Kommo: se já foi enviado antes no CRM, a mídia volta sozinha (ver lib/bots.ts).
          if (anexo.value) dados.midiaKommo = String(anexo.value);
          avisos.push(`Passo "${(pr.text || '').slice(0, 30) || 'mensagem'}": reenviar ${dados.midiaPendente}.`);
        }
        // Mensagem com resposta esperada (botões do Kommo): vira mensagem + "Pausar até responder".
        if (bloco.answer || bloco.no_answer) {
          const esperaId = `${meuId}w`;
          const respondeu = destino(bloco.answer?.[0]?.params?.[0]?.params?.[0]);
          const semResposta = bloco.no_answer ? id(bloco.no_answer.params?.step) : null;
          passos.push({ id: meuId, tipo: 'mensagem', x: pos.x, y: pos.y, dados, saidas: { proximo: esperaId } });
          passos.push({ id: esperaId, tipo: 'pausa', x: pos.x + 160, y: pos.y + 140, dados: { modo: 'resposta', timeoutSegundos: 3600 }, saidas: { resposta: respondeu, timeout: semResposta } });
        } else {
          passos.push({ id: meuId, tipo: 'mensagem', x: pos.x, y: pos.y, dados, saidas: { proximo: gotoFinal } });
        }
        break;
      }
      case 'reaction':
        passos.push({ id: meuId, tipo: 'reacao', x: pos.x, y: pos.y, dados: { emoji: '👍' }, saidas: { proximo: gotoFinal } });
        break;
      case 'waits': {
        const conds: any[] = pr.conditions || [];
        const alvo = (c: any) => c?.action?.type === 'finish' ? null : (c?.action ? id(c.action.step) : null);
        // Igual ao Kommo: um bloco só, com as mesmas condições na mesma ordem; segue pela que acontecer primeiro.
        const condicoes: any[] = [];
        const saidas: Record<string, string | null> = {};
        conds.forEach((c) => {
          const src = c.event?.source;
          let cond: any = null;
          if (src === 'message') cond = { tipo: 'resposta' };
          else if (src === 'timer') cond = { tipo: 'tempo', segundos: Number(c.event?.delay) || 5 };
          else if (src === 'working-time') cond = { tipo: 'horario', de: c.settings?.time_from || '00:00', ate: c.settings?.time_to || '00:00', dias: (c.settings?.week_days || []).map((d: number) => d % 7) };
          if (!cond) { avisos.push(`Condição "${src}" de uma pausa do Kommo não existe no CRM e foi pulada.`); return; }
          saidas[`c${condicoes.length}`] = alvo(c);
          condicoes.push(cond);
        });
        if (condicoes.length) {
          passos.push({ id: meuId, tipo: 'pausa', x: pos.x, y: pos.y, dados: { modo: 'condicoes', condicoes }, saidas });
        } else {
          alias[meuId] = gotoFinal;
        }
        break;
      }
      case 'ai_conditions': {
        const conds: any[] = pr.conditions || [];
        const saidas: Record<string, string | null> = {};
        conds.forEach((c, i) => { saidas[`o${i}`] = destino(c.result?.[0]); });
        saidas.senao = destino(pr.default?.[0]);
        passos.push({ id: meuId, tipo: 'condicao_ia', x: pos.x, y: pos.y, dados: { opcoes: conds.map(c => ({ descricao: String(c.condition || '').replace(/\{\{message_text\}\}/g, '').trim() })) }, saidas });
        break;
      }
      case 'conditions':
      case 'validations': {
        // Kommo: cada bloco tem uma regra com resultado próprio; o "senão" é o goto seguinte.
        const regras = (pr.conditions || []).map((c: any) => ({ operador: 'igual', valor: c.term2 ?? c.condition_value ?? '' }));
        const alvoRegra = destino(pr.result?.[0]);
        const saidas: Record<string, string | null> = { senao: gotoFinal };
        regras.forEach((_: any, i: number) => { saidas[`r${i}`] = alvoRegra; });
        passos.push({ id: meuId, tipo: 'condicao', x: pos.x, y: pos.y, dados: { regras }, saidas });
        break;
      }
      case 'action': {
        if (pr.name === 'set_tag' && Array.isArray(pr.params?.value)) {
          passos.push({ id: meuId, tipo: 'acao', x: pos.x, y: pos.y, dados: { tipo: 'tag_add', valor: pr.params.value.join(', ') }, saidas: { proximo: gotoFinal } });
        } else if (pr.name === 'unset_tag' && Array.isArray(pr.params?.value)) {
          passos.push({ id: meuId, tipo: 'acao', x: pos.x, y: pos.y, dados: { tipo: 'tag_remove', valor: pr.params.value.join(', ') }, saidas: { proximo: gotoFinal } });
        } else if (/close.?talk|talk.?close/i.test(String(pr.name || ''))) {
          passos.push({ id: meuId, tipo: 'acao', x: pos.x, y: pos.y, dados: { tipo: 'fechar_conversa' }, saidas: { proximo: gotoFinal } });
        } else {
          avisos.push(`Ação "${pr.name}" do Kommo não existe no CRM e foi pulada.`);
          alias[meuId] = gotoFinal;
        }
        break;
      }
      case 'start':
        // "Iniciar Salesbot" do Kommo: o ID de lá não vale no CRM — fica o bloco para escolher o bot daqui.
        passos.push({ id: meuId, tipo: 'iniciar_bot', x: pos.x, y: pos.y, dados: { botId: '' }, saidas: {} });
        avisos.push('Bloco "Iniciar Salesbot": escolha no CRM qual bot ele deve iniciar.');
        break;
      default:
        avisos.push(`Bloco "${principal.handler}" do Kommo não existe no CRM e foi pulado.`);
        alias[meuId] = gotoFinal;
    }
  }

  // Liga através dos passos pulados (com proteção contra laço).
  const resolver = (alvo: string | null): string | null => {
    let atual = alvo;
    for (let i = 0; i < 50 && atual && alias[atual] !== undefined; i++) atual = alias[atual];
    return atual && passos.some(p => p.id === atual) ? atual : null;
  };
  passos.forEach(p => { Object.keys(p.saidas).forEach(k => { p.saidas[k] = resolver(p.saidas[k]); }); });

  return {
    nome: String(modelo.name || 'Bot importado'),
    ativo: false,
    gatilhos: [{ tipo: 'manual' }],
    inicio: resolver(id(0)),
    passos,
    avisos: [...new Set(avisos)],
  };
}
