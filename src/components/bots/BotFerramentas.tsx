// Ferramentas do editor de bots (como no Kommo): organizar os blocos, ver/exportar o JSON,
// pré-visualizar a conversa e a visão em LISTA (mais fácil de entender no celular).
import React, { useMemo, useState } from 'react';
import { X, Copy, Download, RotateCcw, Send, ArrowRight, Mic, FileText } from 'lucide-react';
import { cn } from '../SharedUI';
import { variaveisComExemplo } from '../../lib/variaveis';
import { Bot, Passo, INFO_PASSO, saidasDoPasso, rotuloCondicao } from '../../lib/bots';

export // Prévia do anexo: foto, vídeo (dá para assistir) e áudio (dá para ouvir). "compacta" = dentro do bloco no fluxo.
const PreviaMidia = ({ midia, compacta }: { midia: { tipo: string; url: string; nome?: string }; compacta?: boolean }) => {
  // nodrag/nopan: tocar no player não arrasta o bloco nem o fundo.
  if (midia.tipo === 'imagem') return <img src={midia.url} alt={midia.nome || 'Imagem'} className={cn('w-full object-cover bg-black/30', compacta ? 'max-h-32' : 'max-h-64')} loading="lazy" />;
  if (midia.tipo === 'video') return <video src={midia.url} controls preload="metadata" className={cn('nodrag nopan w-full bg-black', compacta ? 'max-h-36' : 'max-h-72')} />;
  if (midia.tipo === 'audio') return (
    <div className={cn('nodrag nopan flex items-center gap-2 bg-emerald-950/40', compacta ? 'px-2 py-1.5' : 'p-2')}>
      <Mic size={14} className="text-emerald-300 shrink-0" />
      <audio src={midia.url} controls preload="metadata" className="w-full h-8" />
    </div>
  );
  return <a href={midia.url} target="_blank" rel="noreferrer" className="nodrag flex items-center gap-2 px-3 py-2 text-[11px] text-primary-300 bg-white/5"><FileText size={14} /> <span className="truncate">{midia.nome || 'Arquivo'}</span></a>;
};

const LARGURA_COLUNA = 400; // com corredor largo entre colunas, para os fios passarem
const ALTURA_BASE = 110;
/** Altura aproximada do card no fluxo (para organizar e para o fio de volta passar por fora). */
export const alturaEstimada = (p: Passo) => ALTURA_BASE + saidasDoPasso(p).length * ALTURA_SAIDA + (p.tipo === 'mensagem' && p.dados?.midia?.url ? 140 : 0);
const ALTURA_SAIDA = 26;

/** Ordem do fluxo (a partir do início), sem repetir; passos soltos vão no fim. */
export function ordemDoFluxo(passos: Passo[], inicio: string | null): { passo: Passo; nivel: number }[] {
  const porId = new Map(passos.map(p => [p.id, p]));
  const nivel = new Map<string, number>();
  const fila: string[] = [];
  if (inicio && porId.has(inicio)) { nivel.set(inicio, 0); fila.push(inicio); }
  while (fila.length) {
    const id = fila.shift()!;
    const p = porId.get(id)!;
    for (const s of saidasDoPasso(p)) {
      const alvo = p.saidas[s.chave];
      if (alvo && porId.has(alvo) && !nivel.has(alvo)) { nivel.set(alvo, nivel.get(id)! + 1); fila.push(alvo); }
    }
  }
  const max = Math.max(-1, ...nivel.values());
  const ordem = passos.filter(p => nivel.has(p.id)).sort((a, b) => nivel.get(a.id)! - nivel.get(b.id)!);
  const soltos = passos.filter(p => !nivel.has(p.id));
  return [...ordem.map(p => ({ passo: p, nivel: nivel.get(p.id)! })), ...soltos.map(p => ({ passo: p, nivel: max + 1 }))];
}

/** "Ajustar diretórios": arruma os blocos em colunas da esquerda para a direita, seguindo as setas. */
export function organizarPassos(passos: Passo[], inicio: string | null): Passo[] {
  const ordem = ordemDoFluxo(passos, inicio);
  const yPorColuna = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  for (const { passo, nivel } of ordem) {
    const y = yPorColuna.get(nivel) || 0;
    pos.set(passo.id, { x: 260 + nivel * LARGURA_COLUNA, y });
    yPorColuna.set(nivel, y + alturaEstimada(passo) + 50);
  }
  // centraliza cada coluna em volta do y=0
  const alturas = new Map<number, number>();
  ordem.forEach(({ nivel }) => alturas.set(nivel, yPorColuna.get(nivel) || 0));
  return passos.map(p => {
    const o = ordem.find(x => x.passo.id === p.id)!;
    const xy = pos.get(p.id)!;
    return { ...p, x: xy.x, y: Math.round(xy.y - (alturas.get(o.nivel) || 0) / 2) };
  });
}

export const FORMATO_EXPORTACAO = 'rafa-crm-bot';
export function jsonDoBot(b: { nome: string; ativo: boolean; gatilhos: any[]; inicio: string | null; passos: Passo[] }) {
  return { formato: FORMATO_EXPORTACAO, versao: 1, nome: b.nome, ativo: false, gatilhos: b.gatilhos, inicio: b.inicio, passos: b.passos };
}
export function baixarJson(nomeArquivo: string, dados: any) {
  const blob = new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${nomeArquivo.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '_') || 'bot'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const Janela = ({ titulo, onFechar, children, larga }: { titulo: string; onFechar: () => void; children: React.ReactNode; larga?: boolean }) => (
  <div className="fixed inset-0 z-[300] bg-black/60 flex items-end md:items-center justify-center" onClick={onFechar}>
    {/* largura máxima em style: o CSS global do CRM (* { max-width: 100% }) anula as classes max-w-* */}
    <div className="w-full bg-slate-900 border border-white/10 rounded-t-2xl md:rounded-2xl shadow-2xl flex flex-col max-h-[90dvh]" style={{ maxWidth: larga ? 820 : 460 }} onClick={e => e.stopPropagation()}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <p className="text-sm font-black text-white">{titulo}</p>
        <button onClick={onFechar} className="text-white/50 hover:text-white p-1" aria-label="Fechar"><X size={16} /></button>
      </div>
      {children}
    </div>
  </div>
);

export const JanelaJson = ({ dados, nome, onFechar }: { dados: any; nome: string; onFechar: () => void }) => {
  const texto = JSON.stringify(dados, null, 2);
  const [copiado, setCopiado] = useState(false);
  return (
    <Janela titulo="Código do bot (JSON)" onFechar={onFechar} larga>
      <pre className="flex-1 overflow-auto p-4 text-[11px] leading-relaxed text-emerald-200/90 font-mono whitespace-pre">{texto}</pre>
      <div className="flex gap-2 p-3 border-t border-white/10">
        <button onClick={async () => { try { await navigator.clipboard.writeText(texto); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* sem permissão */ } }}
          className="flex-1 h-9 rounded-xl bg-white/5 border border-white/10 text-white text-xs font-bold flex items-center justify-center gap-1.5"><Copy size={13} /> {copiado ? 'Copiado' : 'Copiar'}</button>
        <button onClick={() => baixarJson(nome, dados)} className="flex-1 h-9 rounded-xl bg-primary-500/20 border border-primary-500/40 text-primary-100 text-xs font-bold flex items-center justify-center gap-1.5"><Download size={13} /> Exportar arquivo</button>
      </div>
    </Janela>
  );
};

// ---------- Pré-visualizar ----------
type Bolha = { de: 'bot' | 'cliente' | 'info'; texto: string; midia?: { tipo: string; url: string; nome?: string } };
type Espera = { tipo: 'escolha'; opcoes: { rotulo: string; alvo: string | null }[]; titulo: string } | { tipo: 'resposta'; passo: Passo } | null;

const saudacao = () => { const h = new Date().getHours(); return h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; };

export const PreviaBot = ({ passos, inicio, nomeBot, onFechar }: { passos: Passo[]; inicio: string | null; nomeBot: string; onFechar: () => void }) => {
  const porId = useMemo(() => new Map(passos.map(p => [p.id, p])), [passos]);
  const [bolhas, setBolhas] = useState<Bolha[]>([{ de: 'info', texto: 'Simulação: nada é enviado de verdade. Escreva como se fosse o cliente.' }]);
  const [espera, setEspera] = useState<Espera>({ tipo: 'resposta', passo: { id: '__inicio__', tipo: 'pausa', x: 0, y: 0, dados: {}, saidas: {} } as any });
  const [texto, setTexto] = useState('');

  const rodar = (id: string | null, novas: Bolha[] = []) => {
    let atual = id;
    for (let n = 0; n < 40; n++) {
      const p = atual ? porId.get(atual) : null;
      if (!p) { novas.push({ de: 'info', texto: 'Fim do bot.' }); setBolhas(b => [...b, ...novas]); setEspera(null); return; }
      const d = p.dados || {};
      const s = p.saidas || {};
      if (p.tipo === 'mensagem') {
        if (d.rapida) novas.push({ de: 'info', texto: `⚡ Mensagem rápida: ${d.rapida.titulo || ''}` });
        const t = variaveisComExemplo(String(d.texto || ''));
        if (d.midia?.url) novas.push({ de: 'bot', texto: '', midia: d.midia });
        if (t) novas.push({ de: 'bot', texto: t });
        atual = s.proximo ?? null; continue;
      }
      if (p.tipo === 'reacao') { novas.push({ de: 'info', texto: `Reage com ${d.emoji || '👍'}` }); atual = s.proximo ?? null; continue; }
      if (p.tipo === 'acao') { novas.push({ de: 'info', texto: d.tipo === 'fechar_conversa' ? 'Ação: fechar conversa (a próxima mensagem do cliente é conversa nova).' : `Ação: ${d.tipo === 'etapa' ? 'mudar etapa' : d.tipo === 'tag_remove' ? 'remover etiqueta' : 'etiqueta'} ${d.valorNome || d.valor || ''}` }); atual = s.proximo ?? null; continue; }
      if (p.tipo === 'iniciar_bot') {
        novas.push({ de: 'info', texto: s.proximo ? `Roda o bot "${d.botNome || 'escolha o bot'}" e, quando ele terminar, continua aqui.` : `Passa para o bot "${d.botNome || 'escolha o bot'}".` });
        atual = s.proximo ?? null; continue;
      }
      if (p.tipo === 'fim') { if (d.depois === 'bot') novas.push({ de: 'info', texto: `Finaliza e inicia o bot "${d.botNome || 'escolha o bot'}".` }); atual = null; continue; }
      if (p.tipo === 'pausa') {
        const temResposta = d.modo === 'resposta' || (d.modo === 'condicoes' && (d.condicoes || []).some((c: any) => c.tipo === 'resposta'));
        const opcoes = saidasDoPasso(p).map(x => ({ rotulo: x.rotulo || 'Continuar', alvo: s[x.chave] ?? null }));
        if (temResposta && opcoes.length <= 1) { novas.push({ de: 'info', texto: 'Esperando o cliente responder…' }); setBolhas(b => [...b, ...novas]); setEspera({ tipo: 'resposta', passo: p }); return; }
        if (opcoes.length <= 1) { novas.push({ de: 'info', texto: `Pausa: ${d.modo === 'condicoes' ? (d.condicoes || []).map(rotuloCondicao).join(' / ') : 'espera'}` }); atual = opcoes[0]?.alvo ?? null; continue; }
        setBolhas(b => [...b, ...novas]); setEspera({ tipo: 'escolha', titulo: temResposta ? 'Escreva como cliente, ou escolha o que acontece primeiro:' : 'O que acontece primeiro?', opcoes });
        return;
      }
      // condições: na prévia você escolhe o caminho (a IA de verdade só roda no WhatsApp)
      const opcoes = saidasDoPasso(p).map(x => ({ rotulo: x.rotulo || 'Senão', alvo: s[x.chave] ?? null }));
      setBolhas(b => [...b, ...novas]);
      setEspera({ tipo: 'escolha', titulo: p.tipo === 'condicao_ia' ? 'A IA escolheria qual caminho?' : `${INFO_PASSO[p.tipo].nome}: qual caminho?`, opcoes });
      return;
    }
    setBolhas(b => [...b, ...novas, { de: 'info', texto: 'Parou: muitos passos seguidos.' }]);
  };

  const enviar = () => {
    const t = texto.trim();
    if (!t) return;
    setTexto('');
    const bolha: Bolha = { de: 'cliente', texto: t };
    if (espera?.tipo === 'resposta') {
      if (espera.passo.id === '__inicio__') { rodar(inicio, [bolha]); return; }
      const p = espera.passo;
      const chave = p.dados?.modo === 'condicoes' ? `c${(p.dados.condicoes || []).findIndex((c: any) => c.tipo === 'resposta')}` : 'resposta';
      rodar(p.saidas[chave] ?? null, [bolha]); return;
    }
    if (espera?.tipo === 'escolha') {
      const resp = espera.opcoes.find(o => /respondeu/i.test(o.rotulo));
      if (resp) { rodar(resp.alvo, [bolha]); return; }
    }
    setBolhas(b => [...b, bolha]);
  };

  const reiniciar = () => { setBolhas([{ de: 'info', texto: 'Simulação: nada é enviado de verdade. Escreva como se fosse o cliente.' }]); setEspera({ tipo: 'resposta', passo: { id: '__inicio__' } as any }); };

  return (
    <Janela titulo={`Pré-visualizar: ${nomeBot}`} onFechar={onFechar}>
      <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[300px] bg-[#0b141a]">
        {bolhas.map((b, i) => (
          <div key={i} className={cn('flex', b.de === 'cliente' ? 'justify-end' : b.de === 'info' ? 'justify-center' : 'justify-start')}>
            <div className={cn('max-w-[85%] px-3 py-2 rounded-xl text-xs whitespace-pre-wrap',
              b.de === 'cliente' ? 'bg-emerald-700 text-white' : b.de === 'bot' ? 'bg-slate-700 text-white' : 'bg-transparent text-white/40 text-[11px] italic', b.midia && 'p-1 w-64 overflow-hidden')}>
              {b.midia ? <div className="rounded-lg overflow-hidden"><PreviaMidia midia={b.midia} /></div> : b.texto}</div>
          </div>
        ))}
        {espera?.tipo === 'escolha' && (
          <div className="space-y-1.5 pt-1">
            <p className="text-[11px] text-amber-200/80 text-center">{espera.titulo}</p>
            {espera.opcoes.map((o, i) => (
              <button key={i} onClick={() => { setBolhas(b => [...b, { de: 'info', texto: `→ ${o.rotulo}` }]); rodar(o.alvo); }}
                className="w-full text-left px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white flex items-center gap-2"><ArrowRight size={12} className="text-amber-300 shrink-0" /><span className="truncate">{o.rotulo}</span></button>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-2 p-3 border-t border-white/10">
        <button onClick={reiniciar} className="h-9 w-9 shrink-0 rounded-xl bg-white/5 border border-white/10 text-white/60 flex items-center justify-center" title="Recomeçar" aria-label="Recomeçar"><RotateCcw size={14} /></button>
        <input value={texto} onChange={e => setTexto(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') enviar(); }} placeholder="Mensagem do cliente (ex: vocês fazem adesivo?)"
          className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3 text-sm text-white outline-none" />
        <button onClick={enviar} className="h-9 w-9 shrink-0 rounded-xl bg-emerald-600 text-white flex items-center justify-center" aria-label="Enviar"><Send size={14} /></button>
      </div>
    </Janela>
  );
};

// ---------- Visão em lista (celular) ----------
export const ListaDoBot = ({ passos, inicio, selecionado, onSelecionar, onAdicionar }: {
  passos: Passo[]; inicio: string | null; selecionado: string | null;
  onSelecionar: (id: string) => void; onAdicionar: (origem: { no: string; saida: string }) => void;
}) => {
  const ordem = ordemDoFluxo(passos, inicio);
  const numero = new Map(ordem.map((o, i) => [o.passo.id, i + 1]));
  const resumoCurto = (p: Passo) => {
    const d = p.dados || {};
    if (p.tipo === 'mensagem') return [d.rapida ? `⚡ ${d.rapida.titulo || 'Mensagem rápida'}` : '', d.texto || ''].filter(Boolean).join('\n') || (d.midia ? `[${d.midia.tipo}]` : 'Mensagem vazia');
    if (p.tipo === 'pausa') return d.modo === 'condicoes' ? (d.condicoes || []).map(rotuloCondicao).join(' · ') : d.modo === 'resposta' ? 'Até o cliente responder' : d.modo === 'horario' ? 'Pelo horário' : `${d.segundos || 0} s`;
    if (p.tipo === 'condicao_ia') return `${(d.opcoes || []).length} opção(ões) da IA`;
    if (p.tipo === 'acao') return d.tipo === 'fechar_conversa' ? 'Fechar conversa' : `${d.tipo === 'etapa' ? 'Mudar etapa' : 'Etiqueta'}: ${d.valorNome || d.valor || '—'}`;
    if (p.tipo === 'fim') return d.depois === 'bot' ? `Para e inicia: ${d.botNome || 'escolha o bot'}` : 'Só parar';
    if (p.tipo === 'iniciar_bot') return d.botNome || 'Escolha o bot';
    return INFO_PASSO[p.tipo].descricao;
  };
  return (
    <div className="h-full overflow-y-auto p-3 space-y-2">
      {!ordem.length && <p className="text-sm text-white/40 text-center py-8">Nenhum passo ainda. Toque em "Passo" para começar.</p>}
      {ordem.map(({ passo: p }) => {
        const info = INFO_PASSO[p.tipo];
        return (
          <div key={p.id} id={`lista-${p.id}`} className={cn('rounded-xl border bg-slate-900 overflow-hidden', selecionado === p.id ? 'border-white' : 'border-white/10')}>
            <button onClick={() => onSelecionar(p.id)} className="w-full text-left">
              <div className="px-3 py-1.5 text-[10px] font-black uppercase tracking-wider flex items-center gap-2" style={{ background: `${info.cor}26`, color: info.cor }}>
                <span className="w-5 h-5 rounded-md bg-black/30 flex items-center justify-center text-white/80">{numero.get(p.id)}</span>
                {info.nome}{p.id === inicio && <span className="ml-auto text-emerald-300">Início</span>}
              </div>
              {p.tipo === 'mensagem' && p.dados?.midia?.url && <PreviaMidia midia={p.dados.midia} compacta />}
              <p className="px-3 py-2 text-xs text-white/80 whitespace-pre-wrap line-clamp-4">{p.tipo === 'mensagem' && p.dados?.midia?.url ? (p.dados.texto || '') : resumoCurto(p)}</p>
            </button>
            {saidasDoPasso(p).map(sd => {
              const alvo = p.saidas[sd.chave];
              return (
                <div key={sd.chave} className="flex items-center gap-2 px-3 py-1.5 border-t border-white/5 text-[11px]">
                  <span className="text-white/50 truncate flex-1">{sd.rotulo || 'Próximo'}</span>
                  {alvo && numero.has(alvo) ? (
                    <button onClick={() => { onSelecionar(alvo); document.getElementById(`lista-${alvo}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}
                      className="px-2 py-0.5 rounded-md bg-white/5 text-white/80 flex items-center gap-1">vai p/ <b>{numero.get(alvo)}</b> · {INFO_PASSO[porTipo(passos, alvo)].nome}</button>
                  ) : (
                    <button onClick={() => onAdicionar({ no: p.id, saida: sd.chave })} className="px-2 py-0.5 rounded-md border border-dashed border-white/20 text-primary-300">+ Adicionar</button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};
const porTipo = (passos: Passo[], id: string) => passos.find(p => p.id === id)!.tipo;

export function ehExportacaoDoCrm(json: any): json is ReturnType<typeof jsonDoBot> {
  return json && json.formato === FORMATO_EXPORTACAO && Array.isArray(json.passos);
}
export type { Bot };
