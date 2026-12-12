// Feriados e pontos facultativos para o ponto do funcionário. Funções puras, sem Supabase/React.
// Datas sempre "YYYY-MM-DD" (data local). Nacionais fixos + móveis (Páscoa) + regionais (lista abaixo).
// Regras de pagamento: feriado trabalhado = dobro das horas trabalhadas (horas normais + adicional de 100%);
// feriado sem batida = dia abonado (não desconta); hora extra = valor da hora × 1,5.
// Ponto facultativo só avisa: não dobra o dia.
import { somarDias } from './pontoCalc';

// 'folga_abonada' só é exibida (aviso): não dobra e, por enquanto, não altera o cálculo de pagamento/faltas.
export type TipoDiaEspecial = 'feriado' | 'facultativo' | 'folga_abonada';

export interface DiaEspecial {
  data: string;
  nome: string;
  tipo: TipoDiaEspecial;
  /** Facultativo/folga só a partir deste horário ("HH:MM"), ex.: 24/12 e 31/12 após as 14h. */
  apartirDe?: string;
}

// Datas locais (Pará / Santarém). Formato "MM-DD". Só entra aqui o que tem base legal confirmada:
// 15/08 (feriado estadual do Pará) e os 2 feriados MUNICIPAIS de Santarém, confirmados nos decretos da Prefeitura
// (Decreto 062/2024 e Decreto 1.183/2025): 22/06 (aniversário da cidade, Lei Municipal 9.270/1981) e 08/12 (Dia da
// Padroeira, Nossa Senhora da Conceição). Têm a mesma regra de qualquer feriado: trabalhado = dobro (pago ou banco de
// horas, conforme a destinação configurada) e sem batida = dia abonado. 02/10 NÃO é presumido como feriado.
// Outras datas: cadastre com `cadastrarDiasEspeciais` (abaixo) ou inclua nesta lista.
const REGIONAIS: { mmdd: string; nome: string; tipo: TipoDiaEspecial }[] = [
  { mmdd: '06-22', nome: 'Aniversário de Santarém (feriado municipal)', tipo: 'feriado' },
  { mmdd: '08-15', nome: 'Adesão do Pará à Independência', tipo: 'feriado' },
  { mmdd: '12-08', nome: 'Nossa Senhora da Conceição, Padroeira de Santarém (feriado municipal)', tipo: 'feriado' },
];

const NACIONAIS_FIXOS: { mmdd: string; nome: string }[] = [
  { mmdd: '01-01', nome: 'Confraternização Universal' },
  { mmdd: '04-21', nome: 'Tiradentes' },
  { mmdd: '05-01', nome: 'Dia do Trabalho' },
  { mmdd: '09-07', nome: 'Independência do Brasil' },
  { mmdd: '10-12', nome: 'Nossa Senhora Aparecida' },
  { mmdd: '11-02', nome: 'Finados' },
  { mmdd: '11-15', nome: 'Proclamação da República' },
  { mmdd: '11-20', nome: 'Consciência Negra' },
  { mmdd: '12-25', nome: 'Natal' },
];

/** Domingo de Páscoa (algoritmo gregoriano) em YYYY-MM-DD. */
export function pascoa(ano: number): string {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

// Vésperas de Natal e Ano-Novo: ponto facultativo a partir das 14h (não é feriado: sem dobra).
const FACULTATIVOS_FIXOS: { mmdd: string; nome: string; apartirDe: string }[] = [
  { mmdd: '12-24', nome: 'Véspera de Natal', apartirDe: '14:00' },
  { mmdd: '12-31', nome: 'Véspera de Ano-Novo', apartirDe: '14:00' },
];

// Cadastro futuro (feriados, facultativos e folgas abonadas de qualquer ano). Funções puras: quem carrega os dados
// (ex.: tabela do Supabase, quando existir) chama `cadastrarDiasEspeciais` na inicialização. O cadastro prevalece
// sobre o calendário embutido na mesma data.
let CADASTRADOS: DiaEspecial[] = [];

/** Substitui o cadastro de dias especiais. Ignora entradas com data inválida. */
export function cadastrarDiasEspeciais(lista: DiaEspecial[]): void {
  CADASTRADOS = lista.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.data) && !!d.nome);
}

/** Todos os feriados e pontos facultativos do ano, ordenados por data. */
export function diasEspeciaisDoAno(ano: number): DiaEspecial[] {
  const p = pascoa(ano);
  const base: DiaEspecial[] = [
    ...NACIONAIS_FIXOS.map((x) => ({ data: `${ano}-${x.mmdd}`, nome: x.nome, tipo: 'feriado' as const })),
    ...REGIONAIS.map((x) => ({ data: `${ano}-${x.mmdd}`, nome: x.nome, tipo: x.tipo })),
    { data: somarDias(p, -48), nome: 'Carnaval (segunda)', tipo: 'facultativo' },
    { data: somarDias(p, -47), nome: 'Carnaval (terça)', tipo: 'facultativo' },
    { data: somarDias(p, -46), nome: 'Quarta-feira de Cinzas', tipo: 'facultativo' },
    { data: somarDias(p, -2), nome: 'Sexta-feira Santa', tipo: 'feriado' },
    { data: somarDias(p, 60), nome: 'Corpus Christi', tipo: 'facultativo' },
    ...FACULTATIVOS_FIXOS.map((x) => ({ data: `${ano}-${x.mmdd}`, nome: x.nome, tipo: 'facultativo' as const, apartirDe: x.apartirDe })),
  ];
  const cad = CADASTRADOS.filter((d) => d.data.startsWith(`${ano}-`));
  const lista = [...base.filter((d) => !cad.some((c) => c.data === d.data)), ...cad];
  return lista.sort((x, y) => x.data.localeCompare(y.data));
}

/** Feriado/ponto facultativo da data, ou null. */
export function diaEspecial(dateStr: string): DiaEspecial | null {
  const ano = parseInt(dateStr.slice(0, 4), 10);
  return diasEspeciaisDoAno(ano).find((d) => d.data === dateStr) || null;
}

/** Próximos `qtd` feriados/facultativos DEPOIS de `desde` (atravessa a virada do ano). */
export function proximosDiasEspeciais(desde: string, qtd = 5): DiaEspecial[] {
  const ano = parseInt(desde.slice(0, 4), 10);
  return [...diasEspeciaisDoAno(ano), ...diasEspeciaisDoAno(ano + 1)].filter((d) => d.data > desde).slice(0, qtd);
}

/** Dias entre duas datas YYYY-MM-DD (b - a). */
export function diasEntre(a: string, b: string): number {
  return Math.round((new Date(`${b}T12:00:00`).getTime() - new Date(`${a}T12:00:00`).getTime()) / 86400000);
}

// ---- Valores (base: 220h/mês, mesma do cálculo do salário semanal) ----
const HORAS_MENSAIS = 220;
const DIAS_MES = 30;
const CARGA_DIA_PADRAO_MIN = 440; // 44h / 6 dias, usada quando o dia não tem jornada

export const valorHora = (salarioMensal: number) => (salarioMensal > 0 ? salarioMensal / HORAS_MENSAIS : 0);
export const valorDiaria = (salarioMensal: number) => (salarioMensal > 0 ? salarioMensal / DIAS_MES : 0);
/** Valor de 1 minuto de jornada (salário ÷ 220h ÷ 60). Usado no desconto de débito do ponto. */
export const valorMinuto = (salarioMensal: number) => (salarioMensal > 0 ? salarioMensal / (HORAS_MENSAIS * 60) : 0);
/** Feriado trabalhado = dobro da diária. */
export const valorFeriadoTrabalhado = (salarioMensal: number) => 2 * valorDiaria(salarioMensal);
/** Hora extra = valor da hora × 1,5. */
export const valorHoraExtra = (salarioMensal: number) => 1.5 * valorHora(salarioMensal);

export interface DiaParaExtras {
  data: string;
  trabalhados: number; // minutos
  previstos: number; // minutos
  extra: number; // minutos de extra já apurados pelo ponto (fora da tolerância)
}

/** True quando a data é feriado oficial (ponto facultativo não conta). */
export function ehFeriado(dateStr: string): boolean {
  return diaEspecial(dateStr)?.tipo === 'feriado';
}

export interface DetalheFeriado {
  trabalhou: boolean;
  /** Minutos abonados: feriado sem nenhuma batida paga a jornada prevista (não é falta, não desconta). */
  abonoMin: number;
  /** Minutos trabalhados (até a carga do dia) que recebem o adicional de 100% (dobro). */
  adicionalMin: number;
  /** Minutos além da carga do dia: seguem como hora extra. */
  extraAlemMin: number;
}

/**
 * Regra do feriado oficial para um dia (null se o dia não é feriado):
 * - sem batida: dia abonado (paga a jornada prevista, não conta como falta);
 * - com batida: as horas trabalhadas (até a carga do dia) valem o dobro. As horas normais já entram no salário
 *   por hora, então aqui só entra o adicional de 100%. Manhã só = dobro das horas da manhã; dia todo = dobro do dia.
 */
export function detalheFeriado(d: DiaParaExtras, tolerancia = 10): DetalheFeriado | null {
  if (!ehFeriado(d.data)) return null;
  if (d.trabalhados > 0) {
    const carga = d.previstos > 0 ? d.previstos : CARGA_DIA_PADRAO_MIN;
    const alem = d.trabalhados - carga;
    const extraAlemMin = alem > tolerancia ? alem : 0;
    return { trabalhou: true, abonoMin: 0, adicionalMin: d.trabalhados - extraAlemMin, extraAlemMin };
  }
  return { trabalhou: false, abonoMin: Math.max(0, d.previstos), adicionalMin: 0, extraAlemMin: 0 };
}

/**
 * Resumo dos adicionais de uma lista de dias: feriados (abono e adicional de 100%) e minutos de hora extra (×1,5).
 * `valorFeriados` é só o adicional (as horas trabalhadas já estão no salário por hora); `valorAbonos` é a jornada
 * dos feriados não trabalhados. `minutosFeriadoAdicional` é o que vai para o banco de horas se o funcionário
 * escolher banco em vez de pagar.
 */
export function resumoExtras(dias: DiaParaExtras[], salarioMensal: number, tolerancia = 10) {
  let feriadosTrabalhados = 0;
  let feriadosAbonados = 0;
  let minutosExtra = 0;
  let minutosFeriadoAdicional = 0;
  let minutosAbono = 0;
  for (const d of dias) {
    const det = detalheFeriado(d, tolerancia);
    if (det) {
      if (det.trabalhou) {
        feriadosTrabalhados += 1;
        minutosFeriadoAdicional += det.adicionalMin;
        minutosExtra += det.extraAlemMin;
      } else if (det.abonoMin > 0) {
        feriadosAbonados += 1;
        minutosAbono += det.abonoMin;
      }
    } else {
      minutosExtra += d.extra;
    }
  }
  const vh = valorHora(salarioMensal);
  return {
    feriadosTrabalhados,
    feriadosAbonados,
    minutosExtra,
    minutosFeriadoAdicional,
    minutosAbono,
    valorFeriados: (minutosFeriadoAdicional / 60) * vh,
    valorAbonos: (minutosAbono / 60) * vh,
    valorExtras: (minutosExtra / 60) * valorHoraExtra(salarioMensal),
  };
}
