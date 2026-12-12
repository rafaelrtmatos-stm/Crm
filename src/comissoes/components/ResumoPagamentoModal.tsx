import React, { useEffect, useMemo, useState } from 'react';
import { X, Copy, Check, FileText, Image as ImageIcon, Table2, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { calcularPontoSalarioDoCiclo, pontoBoundsDoCiclo } from '../utils/pontoSalario';
import { calcularSalarioSemanal } from '../utils/supabaseStorage';

/** Dados que o painel admin já calcula por funcionário (mesmos números dos cards). */
export interface ResumoStats {
  salarioBase: number;
  totalComissao: number;
  totalDescontos: number;
  totalPago: number;
  saldoAnterior: number;
  /** Previsão da semana (salário + comissão − descontos ± saldo anterior), antes de descontar o que já foi pago. */
  totalEstimadoBruto: number;
  /** Falta pagar: previsão menos o que já foi pago. */
  totalEstimado: number;
  modalidade?: string;
}

export interface ResumoColab {
  id: string;
  nome: string;
  cargo?: string | null;
  ativo?: boolean;
  /** Salário mensal cadastrado (usado para o salário da jornada completa). */
  salario_base?: number;
}

interface Horas {
  previstos: number; // minutos
  trabalhados: number; // minutos
  devidas: number; // minutos
  inicio: string;
  fim: string;
}

interface Linha {
  id: string;
  nome: string;
  cargo: string;
  /** Salário se cumprisse a jornada completa (ex.: 44h). Sem ponto, é o próprio salário. */
  salarioCompleto: number;
  /** Quanto o ponto tirou do salário (horas não trabalhadas, faltas, DSR). Negativo = extras/feriados somaram. */
  ajustePonto: number;
  salarioBase: number;
  comissao: number;
  descontos: number;
  pago: number;
  saldoAnterior: number;
  /** Saldo atual (com descontos e horas não trabalhadas), ANTES de descontar o que já foi pago. */
  saldoAtual: number;
  /** Falta pagar = saldo atual menos o que já foi pago. */
  faltaPagar: number;
  /** Saldo total: o que receberia sem nenhum desconto e com a jornada completa. */
  saldoTotal: number;
  horas: Horas | null;
}

const brl = (v: number) => {
  const n = Number(v) || 0;
  const s = Math.abs(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return n < 0 ? `-${s}` : s;
};

const hm = (min: number) => {
  const m = Math.max(0, Math.round(Number(min) || 0));
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
};

const dm = (iso: string) => {
  const [, m, d] = String(iso || '').split('-');
  return d && m ? `${d}/${m}` : iso;
};

/** Texto de UM funcionário (o mesmo bloco serve para "copiar um" e para "copiar todos"). */
export function textoResumo(l: Linha, inicio: string, fim: string): string {
  const out: string[] = [];
  out.push(`*${l.nome.toUpperCase()}*`);
  out.push(`Período: ${dm(inicio)} a ${dm(fim)}`);
  out.push(`Saldo anterior: ${brl(l.saldoAnterior)}`);
  if (l.salarioCompleto > 0) {
    out.push(`Salário${l.horas ? ` (jornada completa de ${hm(l.horas.previstos)})` : ''}: ${brl(l.salarioCompleto)}`);
  }
  if (l.ajustePonto > 0.005) {
    out.push(
      l.horas && l.horas.devidas > 0
        ? `Horas não trabalhadas (${hm(l.horas.devidas)}): -${brl(l.ajustePonto)}`
        : `Desconto do ponto (faltas/DSR): -${brl(l.ajustePonto)}`
    );
  } else if (l.ajustePonto < -0.005) {
    out.push(`Extras e feriados do ponto: +${brl(-l.ajustePonto)}`);
  }
  if (l.comissao > 0) out.push(`Comissão: ${brl(l.comissao)}`);
  if (l.descontos > 0) out.push(`Descontos: -${brl(l.descontos)}`);
  out.push(`SALDO TOTAL (sem descontos, jornada completa): ${brl(l.saldoTotal)}`);
  out.push(`SALDO ATUAL (com descontos e horas não trabalhadas): ${brl(l.saldoAtual)}`);
  out.push(`Pago: ${brl(l.pago)}`);
  out.push(`FALTA PAGAR: ${brl(l.faltaPagar)}`);
  if (l.horas) {
    out.push(
      `Horas (ponto ${dm(l.horas.inicio)} a ${dm(l.horas.fim)}): previstas ${hm(l.horas.previstos)} | trabalhadas ${hm(l.horas.trabalhados)} | devidas ${hm(l.horas.devidas)}`
    );
  } else {
    out.push('Horas: sem ponto eletrônico neste período');
  }
  return out.join('\n');
}

/** Bloco "Total da equipe": soma de todos os funcionários mostrados (mesmo formato do bloco individual). */
function somarLinhas(ls: Linha[]): Linha {
  const soma = (f: (l: Linha) => number) => ls.reduce((s, l) => s + f(l), 0);
  const comHoras = ls.filter((l) => l.horas);
  const horas: Horas | null = comHoras.length
    ? {
        previstos: comHoras.reduce((s, l) => s + (l.horas as Horas).previstos, 0),
        trabalhados: comHoras.reduce((s, l) => s + (l.horas as Horas).trabalhados, 0),
        devidas: comHoras.reduce((s, l) => s + (l.horas as Horas).devidas, 0),
        inicio: (comHoras[0].horas as Horas).inicio,
        fim: (comHoras[0].horas as Horas).fim,
      }
    : null;
  return {
    id: 'total',
    nome: `Total da equipe (${ls.length})`,
    cargo: '',
    salarioCompleto: soma((l) => l.salarioCompleto),
    ajustePonto: soma((l) => l.ajustePonto),
    salarioBase: soma((l) => l.salarioBase),
    comissao: soma((l) => l.comissao),
    descontos: soma((l) => l.descontos),
    pago: soma((l) => l.pago),
    saldoAnterior: soma((l) => l.saldoAnterior),
    saldoAtual: soma((l) => l.saldoAtual),
    faltaPagar: soma((l) => l.faltaPagar),
    saldoTotal: soma((l) => l.saldoTotal),
    horas,
  };
}

async function copiar(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = texto;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function baixar(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const nomeArquivo = (linhas: Linha[], inicio: string, fim: string, ext: string) =>
  `resumo-${linhas.length === 1 ? linhas[0].nome.toLowerCase().replace(/[^a-z0-9]+/gi, '-') : 'equipe'}-${inicio}_a_${fim}.${ext}`;

function linhasTabela(linhas: Linha[]) {
  return linhas.map((l) => [
    l.nome,
    l.cargo,
    l.saldoAnterior,
    l.salarioCompleto,
    -l.ajustePonto,
    l.comissao,
    l.descontos,
    l.saldoTotal,
    l.saldoAtual,
    l.pago,
    l.faltaPagar,
    l.horas ? hm(l.horas.previstos) : '-',
    l.horas ? hm(l.horas.trabalhados) : '-',
    l.horas ? hm(l.horas.devidas) : '-',
  ]);
}

const CABECALHO = ['Funcionário', 'Cargo', 'Saldo anterior', 'Salário (jornada completa)', 'Horas não trabalhadas / ajuste do ponto', 'Comissão', 'Descontos', 'Saldo total', 'Saldo atual', 'Pago', 'Falta pagar', 'Horas previstas', 'Horas trabalhadas', 'Horas devidas'];

async function exportarXlsx(linhas: Linha[], inicio: string, fim: string) {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet([CABECALHO, ...linhasTabela(linhas)]);
  ws['!cols'] = CABECALHO.map((h, i) => ({ wch: i === 0 ? 24 : i === 1 ? 16 : 16 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Resumo');
  XLSX.writeFile(wb, nomeArquivo(linhas, inicio, fim, 'xlsx'));
}

async function exportarPdf(linhas: Linha[], inicio: string, fim: string) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(14);
  doc.text(`Resumo de pagamento - ${dm(inicio)} a ${dm(fim)}`, 40, 40);
  const corpo = linhasTabela(linhas).map((r) =>
    r.map((c, i) => (i >= 2 && i <= 10 ? brl(Number(c)) : String(c)))
  );
  autoTable(doc, {
    head: [CABECALHO],
    body: corpo,
    startY: 56,
    styles: { fontSize: 9, cellPadding: 4 },
    headStyles: { fillColor: [30, 41, 59] },
  });
  doc.save(nomeArquivo(linhas, inicio, fim, 'pdf'));
}

async function exportarImagem(linhas: Linha[], inicio: string, fim: string) {
  const largura = 900;
  const pad = 28;
  const altLinha = 34;
  const blocos = linhas.map((l) => textoResumo(l, inicio, fim).split('\n').map((t) => t.replace(/\*/g, '')));
  const altura = pad * 2 + 50 + blocos.reduce((s, b) => s + (b.length + 1) * altLinha + 24, 0);
  const escala = 2;
  const canvas = document.createElement('canvas');
  canvas.width = largura * escala;
  canvas.height = altura * escala;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(escala, escala);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, largura, altura);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 26px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  ctx.fillText(`Resumo de pagamento  ${dm(inicio)} a ${dm(fim)}`, pad, pad + 26);
  let y = pad + 50;
  blocos.forEach((b) => {
    const alt = (b.length + 1) * altLinha + 12;
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(pad - 10, y, largura - pad * 2 + 20, alt);
    ctx.fillStyle = '#1e293b';
    b.forEach((t, i) => {
      ctx.font = i === 0 ? 'bold 24px system-ui, -apple-system, sans-serif' : '20px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = i === 0 ? '#b91c1c' : '#1e293b';
      ctx.fillText(t, pad, y + 30 + i * altLinha);
    });
    y += alt + 12;
  });
  await new Promise<void>((resolve) =>
    canvas.toBlob((blob) => {
      if (blob) baixar(blob, nomeArquivo(linhas, inicio, fim, 'png'));
      resolve();
    }, 'image/png')
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  colaboradores: ResumoColab[];
  stats: Record<string, ResumoStats | undefined>;
  /** Semana (ciclo) exibida no painel. */
  inicio: string;
  fim: string;
  rotuloSemana: string;
  onSemanaAnterior: () => void;
  onProximaSemana: () => void;
}

export const ResumoPagamentoModal: React.FC<Props> = ({
  open,
  onClose,
  colaboradores,
  stats,
  inicio,
  fim,
  rotuloSemana,
  onSemanaAnterior,
  onProximaSemana,
}) => {
  const [horas, setHoras] = useState<Record<string, Horas | null>>({});
  const [carregando, setCarregando] = useState(false);
  const [copiado, setCopiado] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const ativos = useMemo(() => colaboradores.filter((c) => c.ativo !== false), [colaboradores]);

  // Horas do ponto da semana que paga este ciclo (calculadas no mesmo código do "Meu salário").
  useEffect(() => {
    if (!open) return;
    let ok = true;
    setCarregando(true);
    (async () => {
      const b = pontoBoundsDoCiclo(inicio, fim);
      const res = await Promise.all(
        ativos.map(async (c) => {
          try {
            const r = await calcularPontoSalarioDoCiclo(c.id, inicio, fim);
            if (!r) return [c.id, null] as const;
            const previstos = (r.dias || []).reduce((s: number, d: any) => s + (Number(d?.dia?.previstos) || 0), 0);
            const trabalhados = Number(r.minutosTrabalhados) || 0;
            return [c.id, { previstos, trabalhados, devidas: Math.max(0, previstos - trabalhados), inicio: b.start, fim: b.end }] as const;
          } catch {
            return [c.id, null] as const;
          }
        })
      );
      if (ok) {
        setHoras(Object.fromEntries(res));
        setCarregando(false);
      }
    })();
    return () => {
      ok = false;
    };
  }, [open, inicio, fim, ativos]);

  const linhas: Linha[] = useMemo(
    () =>
      ativos.map((c) => {
        const s = stats[c.id];
        const h = horas[c.id] ?? null;
        const salarioPainel = Number(s?.salarioBase) || 0;
        // Com ponto, o salário do painel já vem proporcional às horas; o salário da jornada completa é o semanal cadastrado.
        const salarioCompleto = h ? calcularSalarioSemanal(Number(c.salario_base) || 0) : salarioPainel;
        const ajustePonto = h ? salarioCompleto - salarioPainel : 0;
        const comissao = Number(s?.totalComissao) || 0;
        const saldoAnterior = Number(s?.saldoAnterior) || 0;
        const pago = Number(s?.totalPago) || 0;
        return {
          id: c.id,
          nome: c.nome,
          cargo: c.cargo || '',
          salarioCompleto,
          ajustePonto,
          salarioBase: salarioPainel,
          comissao,
          descontos: Number(s?.totalDescontos) || 0,
          pago,
          saldoAnterior,
          saldoAtual: Number(s?.totalEstimadoBruto) || 0,
          faltaPagar: Number(s?.totalEstimado) || 0,
          saldoTotal: salarioCompleto + comissao + saldoAnterior,
          horas: h,
        };
      }),
    [ativos, stats, horas]
  );

  if (!open) return null;

  // Com mais de um funcionário, entra o bloco de total no fim (copiar todos e exportações da equipe).
  const total = linhas.length > 1 ? somarLinhas(linhas) : null;
  const linhasEquipe = total ? [...linhas, total] : linhas;
  const textoTodos = linhasEquipe.map((l) => textoResumo(l, inicio, fim)).join('\n\n');

  const aoCopiar = async (chave: string, texto: string) => {
    const ok = await copiar(texto);
    setCopiado(ok ? chave : null);
    if (ok) setTimeout(() => setCopiado((v) => (v === chave ? null : v)), 1800);
  };

  const exportar = async (chave: string, fn: () => Promise<void>) => {
    setOcupado(chave);
    try {
      await fn();
    } catch (e) {
      console.error('Erro ao exportar resumo:', e);
    } finally {
      setOcupado(null);
    }
  };

  const btn =
    'inline-flex items-center justify-center gap-1.5 px-3 h-9 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card-sec)] hover:bg-[var(--border-color)] text-[var(--text-main)] text-xs font-bold transition-colors disabled:opacity-50';

  return (
    <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4" onClick={onClose}>
      <div
        className="w-full sm:max-w-3xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-[var(--bg-card)] border border-[var(--border-color)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
          <h2 className="text-base sm:text-lg font-black text-[var(--text-main)]">Resumo de pagamento</h2>
          <button type="button" onClick={onClose} className="p-2 -m-2 text-[var(--text-muted)]" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 px-4 pb-2">
          <button type="button" onClick={onSemanaAnterior} className={btn} aria-label="Semana anterior">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs sm:text-sm font-bold text-[var(--text-main)] text-center">{rotuloSemana}</span>
          <button type="button" onClick={onProximaSemana} className={btn} aria-label="Próxima semana">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2 px-4 pb-3 border-b border-[var(--border-color)]">
          <button type="button" className={btn} onClick={() => aoCopiar('todos', textoTodos)} disabled={!linhas.length}>
            {copiado === 'todos' ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
            Copiar todos
          </button>
          <button type="button" className={btn} disabled={!linhas.length || !!ocupado} onClick={() => exportar('xlsx', () => exportarXlsx(linhasEquipe, inicio, fim))}>
            <Table2 className="w-4 h-4" /> Tabela
          </button>
          <button type="button" className={btn} disabled={!linhas.length || !!ocupado} onClick={() => exportar('png', () => exportarImagem(linhasEquipe, inicio, fim))}>
            <ImageIcon className="w-4 h-4" /> Imagem
          </button>
          <button type="button" className={btn} disabled={!linhas.length || !!ocupado} onClick={() => exportar('pdf', () => exportarPdf(linhasEquipe, inicio, fim))}>
            <FileText className="w-4 h-4" /> PDF
          </button>
          {(carregando || ocupado) && <Loader2 className="w-4 h-4 animate-spin self-center text-[var(--text-muted)]" />}
        </div>

        <div className="overflow-y-auto px-4 py-3 space-y-3">
          {!linhas.length && <p className="text-sm text-[var(--text-muted)] py-6 text-center">Nenhum funcionário ativo.</p>}
          {linhas.map((l) => (
            <div key={l.id} className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card-sec)] p-3">
              <pre className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--text-main)] font-sans">{textoResumo(l, inicio, fim)}</pre>
              <div className="flex flex-wrap gap-2 mt-3">
                <button type="button" className={btn} onClick={() => aoCopiar(l.id, textoResumo(l, inicio, fim))}>
                  {copiado === l.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                  Copiar
                </button>
                <button type="button" className={btn} disabled={!!ocupado} onClick={() => exportar('png' + l.id, () => exportarImagem([l], inicio, fim))}>
                  <ImageIcon className="w-4 h-4" /> Imagem
                </button>
                <button type="button" className={btn} disabled={!!ocupado} onClick={() => exportar('pdf' + l.id, () => exportarPdf([l], inicio, fim))}>
                  <FileText className="w-4 h-4" /> PDF
                </button>
              </div>
            </div>
          ))}
          {total && (
            <div className="rounded-2xl border-2 border-emerald-500/60 bg-[var(--bg-card-sec)] p-3">
              <pre className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--text-main)] font-sans">{textoResumo(total, inicio, fim)}</pre>
              <div className="flex flex-wrap gap-2 mt-3">
                <button type="button" className={btn} onClick={() => aoCopiar('total', textoResumo(total, inicio, fim))}>
                  {copiado === 'total' ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                  Copiar total
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ResumoPagamentoModal;
