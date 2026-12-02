// IA de texto do CRM (sugestões do Robozinho, assistente de escrita e aprendizado automático) com a
// API da Groq — a MESMA chave da transcrição de áudio (GROQ_API_KEY), só no servidor.
// A Groq usa o formato da OpenAI (/chat/completions). Sem dependência nova: fetch nativo do Node.
//
// Modelos em ordem de preferência. Se um falhar (fora do ar, desativado pela Groq, limite de uso),
// tenta o próximo. GROQ_MODEL na Vercel permite trocar o modelo principal sem mexer no código.

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

export const MODELOS_GROQ = [...new Set([
  process.env.GROQ_MODEL,
  // llama-3.3-70b-versatile passou a responder 404 (model_not_found) nesta conta: fica por último.
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  // Reserva com limite próprio na Groq (quando os gpt-oss batem o limite do plano grátis).
  'llama-3.1-8b-instant',
  'llama-3.3-70b-versatile',
].filter(Boolean))];

export function chaveGroqTexto() {
  return process.env.GROQ_API_KEY;
}

export const ERRO_SEM_CHAVE = 'IA não configurada — adicione a variável GROQ_API_KEY no painel da Vercel (Settings > Environment Variables).';

// Gera texto com a Groq. Devolve { texto, modelo } ou null se todos os modelos falharem
// (o motivo fica no log da Vercel com a etiqueta `tag`). `validar(texto)` permite pular pro próximo
// modelo quando a resposta veio vazia/inútil (ex: JSON inválido).
export async function gerarTextoGroq({ prompt, system, temperature = 0.4, maxTokens = 600, json = false, timeoutMs = 10 * 1000, tag = 'groq', validar }) {
  const apiKey = chaveGroqTexto();
  if (!apiKey) return null;

  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });

  for (const modelo of MODELOS_GROQ) {
    const body = { model: modelo, messages, temperature, max_completion_tokens: maxTokens };
    if (json) body.response_format = { type: 'json_object' };
    // Os modelos gpt-oss "pensam" antes de responder; esforço baixo mantém a resposta rápida.
    if (modelo.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';

    try {
      const resposta = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!resposta.ok) {
        const corpo = await resposta.text().catch(() => '');
        console.warn(`[${tag}] Groq (${modelo}) HTTP ${resposta.status}: ${corpo.replace(/\s+/g, ' ').slice(0, 200)}`);
        // Chave inválida/sem permissão: nenhum outro modelo vai funcionar, não adianta insistir.
        if (resposta.status === 401 || resposta.status === 403) return null;
        continue;
      }

      const dados = await resposta.json();
      const texto = String(dados?.choices?.[0]?.message?.content || '').trim();
      if (!texto || (validar && !validar(texto))) {
        console.warn(`[${tag}] Groq (${modelo}) respondeu sem conteúdo utilizável.`);
        continue;
      }
      return { texto, modelo };
    } catch (err) {
      console.warn(`[${tag}] falha no modelo ${modelo}:`, err?.message || err);
    }
  }

  console.error(`[${tag}] todos os modelos da Groq falharam.`);
  return null;
}
