// Status AGENDADO: fica guardado em robozinho_knowledge (tipo 'status_agendado') e o relógio
// (rota enviar-agendadas, a cada minuto) posta na hora marcada, em lotes (status-fila.js) — mesmo com o CRM fechado.
//   campos: { st: {tipo, texto, mediaUrl, corFundo}, quando: ISO, estado: 'pendente'|'postando'|'postado'|'falhou',
//             erro?, criadoEm, criadoPor?, postadoEm?, total?, lotes? }
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';

const TIPO = 'status_agendado';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

/** Corpo do sendStatus da Evolution a partir do que o CRM manda ({tipo, texto, mediaUrl, corFundo}). */
export function montarCorpoStatus(st) {
  const tipo = ['text', 'image', 'video', 'audio'].includes(st?.tipo) ? st.tipo : 'text';
  const texto = String(st?.texto || '').slice(0, 700);
  const mediaUrl = typeof st?.mediaUrl === 'string' ? st.mediaUrl : '';
  if (tipo === 'text' && !texto.trim()) throw new Error('Escreva o texto do status.');
  if (tipo !== 'text' && !/^https?:\/\//.test(mediaUrl)) throw new Error('Faltou a imagem/vídeo do status.');
  const corFundo = /^#[0-9a-f]{6}$/i.test(String(st?.corFundo || '')) ? st.corFundo : '#128c7e';
  return {
    type: tipo,
    content: tipo === 'text' ? texto : mediaUrl,
    ...(tipo !== 'text' && texto ? { caption: texto } : {}),
    ...(tipo === 'text' ? { backgroundColor: corFundo, font: 1 } : {}),
  };
}

function limparSt(st) {
  montarCorpoStatus(st); // valida
  return { tipo: st.tipo, texto: String(st.texto || '').slice(0, 700), mediaUrl: st.mediaUrl || '', corFundo: st.corFundo || null };
}

const paraItem = (l) => ({ id: l.id, ...l.campos });

export async function agendarStatus(st, quando, criadoPor) {
  const t = new Date(quando);
  if (Number.isNaN(t.getTime())) throw new Error('Data/hora inválida.');
  if (t.getTime() < Date.now() - 60 * 1000) throw new Error('Esse horário já passou.');
  const campos = { st: limparSt(st), quando: t.toISOString(), estado: 'pendente', criadoEm: new Date().toISOString(), criadoPor: criadoPor || null };
  const r = await rest('robozinho_knowledge', {
    method: 'POST', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ company_id: COMPANY_ID, tipo: TIPO, titulo: `ag-${Date.now()}`, conteudo: '', status: 'approved', campos }),
  });
  return paraItem(r[0]);
}

/** Agendados entre duas datas (padrão: de 2 dias atrás até 60 dias à frente). */
export async function listarStatusAgendados(desde, ate) {
  const d = new Date(desde || Date.now() - 2 * 86400000).toISOString();
  const a = new Date(ate || Date.now() + 60 * 86400000).toISOString();
  const linhas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.${TIPO}&campos->>quando=gte.${encodeURIComponent(d)}&campos->>quando=lte.${encodeURIComponent(a)}&select=id,campos&order=id.asc&limit=500`);
  return (linhas || []).map(paraItem).sort((x, y) => String(x.quando).localeCompare(String(y.quando)));
}

export async function alterarStatusAgendado(id, { quando, st } = {}) {
  const atual = (await rest(`robozinho_knowledge?id=eq.${encodeURIComponent(id)}&tipo=eq.${TIPO}&select=id,campos&limit=1`))?.[0];
  if (!atual) throw new Error('Agendamento não encontrado.');
  if (atual.campos?.estado !== 'pendente' && atual.campos?.estado !== 'falhou') throw new Error('Esse status já foi postado.');
  const campos = { ...atual.campos, estado: 'pendente', erro: null };
  if (quando) {
    const t = new Date(quando);
    if (Number.isNaN(t.getTime())) throw new Error('Data/hora inválida.');
    campos.quando = t.toISOString();
  }
  if (st) campos.st = limparSt(st);
  await rest(`robozinho_knowledge?id=eq.${atual.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos }) });
  return { id: atual.id, ...campos };
}

export async function cancelarStatusAgendado(id) {
  await rest(`robozinho_knowledge?id=eq.${encodeURIComponent(id)}&tipo=eq.${TIPO}&campos->>estado=neq.postando`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
}

/** Relógio: posta os vencidos. Trava cada um (pendente -> postando) para dois relógios não postarem o mesmo. */
export async function processarStatusAgendados() {
  const agora = new Date().toISOString();
  const vencidos = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.${TIPO}&campos->>estado=eq.pendente&campos->>quando=lte.${encodeURIComponent(agora)}&select=id,campos&order=id.asc&limit=3`).catch(() => []);
  const { postarStatusEmLotes } = await import('./status-fila.js');
  for (const l of vencidos || []) {
    const travado = await rest(`robozinho_knowledge?id=eq.${l.id}&campos->>estado=eq.pendente`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ campos: { ...l.campos, estado: 'postando' } }),
    }).catch(() => []);
    if (!travado?.length) continue;
    // Muito atrasado (relógio parado / Evolution fora por horas): não posta status velho.
    const atraso = Date.now() - new Date(l.campos.quando).getTime();
    let campos;
    if (atraso > 6 * 3600 * 1000) {
      campos = { ...l.campos, estado: 'falhou', erro: 'Passou mais de 6 horas do horário e não foi postado.' };
    } else {
      try {
        const r = await postarStatusEmLotes(montarCorpoStatus(l.campos.st));
        campos = r.primeiro === 'ok' || r.lotes > 1
          ? { ...l.campos, estado: 'postado', postadoEm: new Date().toISOString(), total: r.total, lotes: r.lotes, erro: null }
          : { ...l.campos, estado: 'falhou', erro: 'A Evolution não aceitou o status (está conectada?).' };
      } catch (err) {
        campos = { ...l.campos, estado: 'falhou', erro: String(err?.message || err).slice(0, 200) };
      }
    }
    await rest(`robozinho_knowledge?id=eq.${l.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ campos }) }).catch(() => null);
    console.log(`[status-agenda] ${l.id} -> ${campos.estado}${campos.erro ? ` (${campos.erro})` : ''}`);
    if (campos.estado === 'falhou') {
      try {
        const { enviarPush } = await import('./push.js');
        await enviarPush({ titulo: 'Status agendado não foi postado', corpo: campos.erro || 'Toque para ver na Agenda.', tag: `status-agendado-${l.id}` });
      } catch { /* sem push: fica marcado como Falhou na Agenda */ }
    }
  }
}
