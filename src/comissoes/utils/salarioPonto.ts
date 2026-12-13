// FONTE ÚNICA das regras financeiras do ponto eletrônico (módulo puro: sem Supabase, sem React).
// Todas as telas (Meu Ponto, Meu Salário, Dashboard, Caixa, Funcionários/Admin e Previsão de Recebimento)
// obtêm o salário-base semanal e o débito do ponto daqui — direta ou indiretamente via `pontoSalario.ts`.
//
// Regras:
// - Salário proporcional = horas trabalhadas × (salário ÷ 220).
// - Feriado sem batida é abonado (jornada prevista paga, nunca é falta).
// - Feriado trabalhado: adicional de 100% (as horas normais já estão no proporcional).
// - Horas extras = minutos × 1,5 × valor da hora.
// - DSR: uma diária (salário ÷ 30), descontada UMA ÚNICA VEZ por semana quando há falta injustificada (dia inteiro ou
//   só um período, ex.: uma manhã). Feriado sem batida é abonado e nunca conta como falta. O admin pode ativar/desativar
//   o desconto da semana (`descontarDSR`, salvo em ponto_dsr_semanal); sem decisão salva vale a regra automática.
// - Destinação das extras/adicional de feriado: 'pagar' (entra no salário) OU 'folga' (vai para o banco de horas).
//   Nunca os dois: `minutosParaBanco` só é > 0 quando a destinação é 'folga'.
import { analisarDia, AnaliseDia, AusenciaParcial, detectarAusenciaParcial, jornadaDoDia, PontoJornada, PontoRegistro } from '../../lib/pontoCalc';
import { resumoExtras, detalheFeriado, ehFeriado, valorHora, valorDiaria, valorMinuto } from '../../lib/feriados';

export type DestinacaoExtras = 'pagar' | 'folga';

// A destinação (pagar extras ou levar ao banco de horas) é guardada no banco (ponto_funcionarios.destinacao_extra),
// para o celular do colaborador ver o mesmo que o administrador definiu. O localStorage fica só como cache/legado.
const chaveDestinacao = (colaboradorId: string) => `rpro_ponto_dest_${colaboradorId}`;

/** Normaliza o valor vindo do banco: 'folga' = banco de horas; qualquer outra coisa = pagar. */
export function normalizarDestinacao(v: unknown): DestinacaoExtras {
  return v === 'folga' ? 'folga' : 'pagar';
}

/**
 * Destinação só do adicional do feriado trabalhado (ponto_funcionarios.destinacao_feriado).
 * null = não definida: o adicional do feriado segue a mesma destinação das horas extras.
 */
export function normalizarDestinacaoFeriado(v: unknown): DestinacaoExtras | null {
  return v === 'pagar' || v === 'folga' ? v : null;
}

/** Valor salvo neste navegador (legado), ou null se nunca foi definido. */
export function lerDestinacaoLocal(colaboradorId: string): DestinacaoExtras | null {
  try {
    const v = localStorage.getItem(chaveDestinacao(colaboradorId));
    return v === null ? null : normalizarDestinacao(v);
  } catch { return null; }
}

export function getDestinacaoExtras(colaboradorId: string): DestinacaoExtras {
  return lerDestinacaoLocal(colaboradorId) ?? 'pagar';
}

export function setDestinacaoExtras(colaboradorId: string, destinacao: DestinacaoExtras): void {
  try { localStorage.setItem(chaveDestinacao(colaboradorId), destinacao); } catch { /* sem storage */ }
}

/** Dia já reduzido ao que o cálculo financeiro precisa. */
export interface DiaPonto {
  data: string;
  trabalhados: number; // minutos
  previstos: number; // minutos
  extra: number; // minutos de extra apurados pelo ponto (fora da tolerância)
  /** Falta = ausente num dia de trabalho que não é feriado. Regra ÚNICA (antes havia 2 versões). */
  falta: boolean;
  /** Ausência de só um período (manhã/tarde) com batidas no outro. Nunca em feriado nem em dia já marcado como `falta`. */
  faltaParcial: AusenciaParcial;
  /** A jornada do dia é de trabalho (usado só na apuração do banco de horas). */
  jornadaTrabalha: boolean;
}

export interface DiaPontoAnalisado {
  data: string;
  r: PontoRegistro | undefined;
  j: PontoJornada | undefined;
  a: AnaliseDia;
  dia: DiaPonto;
}

/** Os 7 dias da semana do ponto a partir de `inicio`, já analisados (única implementação do laço). */
export function analisarSemanaPonto(
  inicio: string,
  registros: PontoRegistro[],
  jornadas: PontoJornada[],
  tolerancia: number,
  hoje: string
): DiaPontoAnalisado[] {
  const rMap = new Map(registros.map((rx) => [rx.data, rx]));
  const startD = new Date(inicio + 'T12:00:00');
  const lista: DiaPontoAnalisado[] = [];
  for (let i = 0; i < 7; i++) {
    const data = new Date(startD.getTime() + i * 86400000).toISOString().split('T')[0];
    const dow = new Date(data + 'T12:00:00').getDay();
    const r = rMap.get(data);
    // Seleciona a versão da jornada vigente na data; não reutiliza uma escala antiga só porque veio primeiro do banco.
    const j = jornadaDoDia(jornadas, data) || null;
    const a = analisarDia(r, j ?? null, data, hoje, tolerancia);
    const diaDeTrabalho = j ? !!j.trabalha : dow !== 0;
    const falta = a.status === 'ausente' && diaDeTrabalho && !ehFeriado(data);
    const faltaParcial: AusenciaParcial =
      !falta && diaDeTrabalho && !ehFeriado(data) ? detectarAusenciaParcial(r, j ?? null, data, hoje, tolerancia) : null;
    lista.push({
      data,
      r,
      j,
      a,
      dia: {
        data,
        trabalhados: a.trabalhados,
        previstos: a.previstos,
        extra: a.extra,
        falta,
        faltaParcial,
        jornadaTrabalha: !!(j && j.trabalha),
      },
    });
  }
  return lista;
}

export interface EntradaSalarioPonto {
  salarioMensal: number;
  tolerancia: number;
  dias: DiaPonto[];
  destinacao: DestinacaoExtras;
  /** Destinação só do adicional do feriado trabalhado. null/undefined = segue `destinacao` (horas extras). */
  destinacaoFeriado?: DestinacaoExtras | null;
  /** 'meta' não tem salário-base. */
  modalidade?: string | null;
  /** Minutos negativos lançados no banco de horas na semana do ponto. */
  debitoMin?: number;
  /**
   * Decisão salva do admin para o DSR desta semana: true = desconta, false = não desconta.
   * null/undefined = automático (desconta quando há falta injustificada).
   */
  descontarDSR?: boolean | null;
}

export interface ResultadoSalarioPonto {
  minutosTrabalhados: number;
  /** Faltas de dia inteiro. */
  faltas: number;
  /** Faltas de só um período (manhã/tarde). */
  faltasParciais: number;
  /** Há falta injustificada (dia inteiro ou parcial) na semana: o DSR pode ser descontado. */
  dsrAplicavel: boolean;
  /** Decisão salva (true/false) ou null quando está no automático. */
  dsrDecisao: boolean | null;
  /** DSR efetivamente descontado nesta semana (aplicável E ativado). */
  dsrDesconta: boolean;
  extras: ReturnType<typeof resumoExtras>;
  pagaExtras: boolean;
  /** O adicional do feriado trabalhado é pago em dinheiro (true) ou vai para o banco de horas (false). */
  pagaFeriado: boolean;
  salarioHorasTrabalhadas: number;
  descontoDSR: number;
  valorAbonos: number;
  valorFeriadosPago: number;
  valorExtrasPago: number;
  /** Minutos (adicional de feriado + extras) que vão para o banco de horas. 0 quando a destinação é 'pagar'. */
  minutosParaBanco: number;
  /** Salário-base semanal do ponto (sem débito do banco). */
  base: number;
  debitoMin: number;
  debitoVal: number;
}

export function calcularSalarioPonto(e: EntradaSalarioPonto): ResultadoSalarioPonto {
  const salarioMensal = Number(e.salarioMensal) || 0;
  const pagaExtras = e.destinacao === 'pagar';
  const pagaFeriado = (e.destinacaoFeriado ?? e.destinacao) === 'pagar';
  const minutosTrabalhados = e.dias.reduce((s, d) => s + d.trabalhados, 0);
  const faltas = e.dias.filter((d) => d.falta).length;
  const faltasParciais = e.dias.filter((d) => !d.falta && !!d.faltaParcial).length;
  const dsrAplicavel = faltas + faltasParciais > 0;
  const dsrDecisao = typeof e.descontarDSR === 'boolean' ? e.descontarDSR : null;
  // Uma única diária por semana, não importa quantas faltas; sem decisão salva vale a regra automática (descontar).
  const dsrDesconta = dsrAplicavel && (dsrDecisao ?? true);
  const extras = resumoExtras(
    e.dias.map((d) => ({ data: d.data, trabalhados: d.trabalhados, previstos: d.previstos, extra: d.extra })),
    salarioMensal,
    e.tolerancia
  );
  // Feriado sem batida é abonado (sempre pago); o adicional do dobro e as extras vão para o salário OU para o banco.
  const valorFeriadosPago = pagaFeriado ? extras.valorFeriados : 0;
  const valorExtrasPago = pagaExtras ? extras.valorExtras : 0;
  const valFer = extras.valorAbonos + valorFeriadosPago;

  const salarioHorasTrabalhadas = valorHora(salarioMensal) * (minutosTrabalhados / 60);
  const descontoDSR = dsrDesconta ? valorDiaria(salarioMensal) : 0;
  const base = e.modalidade === 'meta' ? 0 : Math.max(0, salarioHorasTrabalhadas + valFer + valorExtrasPago - descontoDSR);

  const debitoMin = Math.max(0, Number(e.debitoMin) || 0);
  const debitoVal = debitoMin > 0 ? debitoMin * valorMinuto(salarioMensal) : 0;

  return {
    minutosTrabalhados,
    faltas,
    faltasParciais,
    dsrAplicavel,
    dsrDecisao,
    dsrDesconta,
    extras,
    pagaExtras,
    pagaFeriado,
    salarioHorasTrabalhadas,
    descontoDSR,
    valorAbonos: extras.valorAbonos,
    valorFeriadosPago,
    valorExtrasPago,
    minutosParaBanco: (pagaFeriado ? 0 : extras.minutosFeriadoAdicional) + (pagaExtras ? 0 : extras.minutosExtra),
    base,
    debitoMin,
    debitoVal,
  };
}

/**
 * Crédito positivo de minutos da semana destinado ao banco (cálculo em tela, sem gravar nada).
 * Déficits por faltas/ausências NÃO são lançados automaticamente no banco: permanecem como falta.
 * Com destinação 'folga', somente o excedente positivo pode aparecer como crédito; lançamentos de débito
 * exigem ação explícita do administrador em Banco de Horas.
 */
export function minutosDiferencaSemanaBanco(
  dias: DiaPonto[],
  destinacao: DestinacaoExtras,
  tolerancia: number,
  hoje: string,
  destinacaoFeriado?: DestinacaoExtras | null
): number {
  const paga = destinacao === 'pagar';
  const pagaFer = (destinacaoFeriado ?? destinacao) === 'pagar';
  return dias.reduce((s, d) => {
    if (d.data > hoje) return s;
    // Feriado: nunca gera débito (faltou = abonado). Se o adicional for para o banco, entra como crédito.
    const fer = detalheFeriado({ data: d.data, trabalhados: d.trabalhados, previstos: d.previstos, extra: d.extra }, tolerancia);
    if (fer) {
      if (!fer.trabalhou) return s; // Feriado sem batida (abonado) não gera débito nenhum
      // O adicional do dobro segue a destinação do feriado; o que passar da jornada é hora extra e segue a das extras.
      return s + (pagaFer ? 0 : fer.adicionalMin) + (paga ? 0 : fer.extraAlemMin);
    }
    if (d.jornadaTrabalha) {
      const diff = d.trabalhados - d.previstos;
      // Se trabalhou menos que o previsto, gera déficit (negativo). Se trabalhou mais e é para pagar, desconta as extras pagas em dinheiro.
      if (diff < 0) return s + diff;
      return s + Math.max(0, diff - (paga ? d.extra : 0));
    }
    return s;
  }, 0);
}
