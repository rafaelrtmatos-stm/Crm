// CONTEXTO ENXUTO PARA A IA — manda só o que tem a ver com o assunto da conversa.
//
// O plano grátis da Groq aceita 8 mil "tokens" por minuto. Só o roteiro da empresa (company_info) tem
// ~16 mil letras; com memória, catálogo, exemplos e conversa, UMA pergunta passava do limite e a IA
// recusava ("limite da Groq"). Aqui cada parte grande vira pedaços e entram só os mais ligados às
// palavras do assunto (sempre com um começo fixo, para a IA não perder a identidade da empresa).

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function pontos(texto, chaves) {
  if (!chaves.length) return 0;
  const t = semAcento(texto);
  let p = 0;
  for (const c of chaves) if (c && t.includes(c)) p += 1;
  return p;
}

// Linha que abre uma seção: "2. PRINCIPAIS SERVIÇOS", "FACHADAS", "## Preços", "**Prazos**".
const ehTitulo = (linha) => {
  const l = linha.trim();
  if (!l || l.length > 80) return false;
  return /^#{1,4}\s/.test(l) || /^\*\*[^*]+\*\*:?$/.test(l) || /^\d{1,2}[.)]\s+\S/.test(l)
    || (/^[A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9][A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9 /&,()–-]{3,}:?$/.test(l) && /[A-ZÁÉÍÓÚÂÊÔÃÕÇ]{3}/.test(l));
};

/** Quebra um texto longo em seções (pelo título de cada uma). */
export function emSecoes(texto) {
  const secoes = [];
  let atual = [];
  for (const linha of String(texto || '').split('\n')) {
    if (ehTitulo(linha) && atual.join('').trim()) { secoes.push(atual.join('\n').trim()); atual = []; }
    atual.push(linha);
  }
  if (atual.join('').trim()) secoes.push(atual.join('\n').trim());
  return secoes;
}

/**
 * Texto longo → só as seções mais ligadas ao assunto, até `limite` letras, na ordem original.
 * A 1a seção (identidade) entra sempre, cortada em `inicio` letras.
 */
export function trechosRelevantes(texto, palavras, limite = 3500, inicio = 700) {
  const t = String(texto || '').trim();
  if (t.length <= limite) return t;
  const secoes = emSecoes(t);
  const chaves = (palavras || []).map(semAcento);
  const escolhidas = new Map();
  let usado = 0;
  // Começo fixo (título + identidade da empresa): as primeiras seções até `inicio` letras.
  for (let i = 0; i < secoes.length && usado < inicio; i++) {
    const resto = inicio - usado;
    const pedaco = secoes[i].length > resto ? `${secoes[i].slice(0, resto)}…` : secoes[i];
    escolhidas.set(i, pedaco);
    usado += pedaco.length;
  }
  const ordem = secoes.map((s, i) => ({ i, p: pontos(s, chaves) })).filter((x) => !escolhidas.has(x.i) && x.p > 0).sort((a, b) => b.p - a.p || a.i - b.i);
  for (const { i } of ordem) {
    const s = secoes[i];
    const resto = limite - usado;
    if (resto < 200) break;
    const pedaco = s.length > resto ? `${s.slice(0, resto - 1)}…` : s;
    escolhidas.set(i, pedaco);
    usado += pedaco.length;
  }
  return [...escolhidas.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s).join('\n\n');
}

/**
 * Lista de itens → os mais ligados ao assunto (empate: ordem original), até `limite` letras.
 * `texto(item)` diz onde procurar; `formatar(item)` monta a linha.
 */
export function itensRelevantes(lista, palavras, limite, texto, formatar) {
  const chaves = (palavras || []).map(semAcento);
  const marcados = (lista || []).map((item, i) => ({ item, i, p: pontos(texto(item), chaves) }));
  marcados.sort((a, b) => b.p - a.p || a.i - b.i);
  const saida = [];
  let usado = 0;
  for (const m of marcados) {
    const linha = formatar(m.item);
    if (!linha) continue;
    if (usado + linha.length > limite) { if (saida.length) continue; }
    saida.push({ i: m.i, linha });
    usado += linha.length;
    if (usado >= limite) break;
  }
  return saida.sort((a, b) => a.i - b.i).map((x) => x.linha).join('\n');
}

/** Igual a itensRelevantes, mas devolve os próprios itens (cabem em `limite` letras medidas por `tamanho`). */
export function selecionarItens(lista, palavras, limite, texto, tamanho = (i) => texto(i).length) {
  const chaves = (palavras || []).map(semAcento);
  const marcados = (lista || []).map((item, i) => ({ item, i, p: pontos(texto(item), chaves) }));
  marcados.sort((a, b) => b.p - a.p || a.i - b.i);
  const saida = [];
  let usado = 0;
  for (const m of marcados) {
    const n = tamanho(m.item);
    if (usado + n > limite && saida.length) continue;
    saida.push(m);
    usado += n;
    if (usado >= limite) break;
  }
  return saida.sort((a, b) => a.i - b.i).map((m) => m.item);
}

/** Corta do COMEÇO (fica o final, o mais recente) — usado na conversa. */
export function ultimasLetras(texto, limite) {
  const t = String(texto || '');
  return t.length <= limite ? t : `…${t.slice(t.length - limite)}`;
}
