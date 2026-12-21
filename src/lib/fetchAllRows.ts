/**
 * O Supabase devolve no máximo 1.000 linhas por consulta. Quem faz um
 * `select('*')` simples numa tabela maior que isso recebe só as primeiras
 * 1.000 e o resto "some" da tela. Este helper busca página por página até
 * acabar.
 *
 * Use sempre com `.order(...)` estável (de preferência terminando em
 * `.order('id')`), senão as páginas podem repetir ou pular linhas.
 *
 * Colunas enxutas (opcional): quem chama pode passar `opts.columns` com a
 * lista de colunas que a tela realmente lê e usar o 3º argumento do builder
 * no `.select(cols)`. Se a consulta enxuta falhar (ex.: coluna renomeada no
 * banco), a varredura recomeça UMA vez com `select('*')` — mesmo padrão do
 * leadsStore — pra tela nunca ficar vazia por causa do enxugamento.
 * Chamadas sem `opts.columns` seguem exatamente como antes (`'*'`).
 *
 * Exemplo:
 *   const { data, error } = await fetchAllRows(
 *     (from, to, cols) =>
 *       supabase.from('clientes').select(cols).order('full_name').order('id').range(from, to),
 *     1000,
 *     { columns: 'id, full_name, phone' },
 *   );
 */
export async function fetchAllRows<T = any>(
  buildQuery: (from: number, to: number, cols: string) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  opts?: { columns?: string },
): Promise<{ data: T[]; error: any }> {
  const cols = (opts?.columns || '*').trim() || '*';
  let usando = cols;
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery(from, from + pageSize - 1, usando);
    if (error) {
      if (usando !== '*') {
        // Fallback único: recomeça a varredura inteira com o select completo.
        console.warn('[fetchAllRows] consulta enxuta falhou, voltando ao select completo:', error);
        usando = '*';
        all.length = 0;
        from = -pageSize;
        continue;
      }
      return { data: all, error };
    }
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return { data: all, error: null };
}
