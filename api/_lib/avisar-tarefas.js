// Aviso das TAREFAS na hora marcada (crm_agendamentos tipo 'tarefa', status 'pendente').
// Chamado a cada minuto pelo relógio (rota enviar-agendadas, pg_cron). Manda notificação push para
// TODOS os aparelhos inscritos; o toque abre a conversa do cliente na aba Tarefas (public/sw.js).
// Para não repetir o aviso, guarda uma marca em robozinho_knowledge (tipo 'tarefa_avisada') com o id
// do agendamento + a data/hora: se a tarefa for remarcada/adiada, a nova hora avisa de novo.
import { SUPABASE_URL, COMPANY_ID, supabaseHeaders } from './whatsapp-config.js';
import { enviarPush, pushConfigurado } from './push.js';

async function rest(caminho, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...init, headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(init.headers || {}) }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text().catch(() => '')}`.slice(0, 300));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

const hora = (iso) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export async function avisarTarefasVencidas() {
  if (!pushConfigurado()) return 0;
  try {
    const agora = new Date();
    const desde = new Date(agora.getTime() - 6 * 60 * 60 * 1000).toISOString(); // tarefas vencidas há até 6 h
    const tarefas = await rest(`crm_agendamentos?company_id=eq.${COMPANY_ID}&tipo=eq.tarefa&status=eq.pendente&data_hora=lte.${encodeURIComponent(agora.toISOString())}&data_hora=gte.${encodeURIComponent(desde)}&select=id,titulo,cliente_nome,cliente_telefone,data_hora&order=data_hora.asc&limit=20`);
    if (!tarefas?.length) return 0;
    const chaves = tarefas.map((t) => `${t.id}@${t.data_hora}`);
    const filtro = `(${chaves.map((c) => `"${c.replace(/"/g, '')}"`).join(',')})`;
    const jaAvisadas = await rest(`robozinho_knowledge?company_id=eq.${COMPANY_ID}&tipo=eq.tarefa_avisada&titulo=in.${encodeURIComponent(filtro)}&select=titulo`).catch(() => []);
    const feitas = new Set((jaAvisadas || []).map((x) => x.titulo));
    let enviados = 0;
    for (const t of tarefas) {
      const chave = `${t.id}@${t.data_hora}`;
      if (feitas.has(chave)) continue;
      // Marca ANTES de mandar: se dois relógios rodarem juntos, o segundo encontra a marca e não repete.
      const marcou = await rest('robozinho_knowledge', {
        method: 'POST', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ company_id: COMPANY_ID, tipo: 'tarefa_avisada', titulo: chave, conteudo: '', campos: { agendamentoId: t.id, em: agora.toISOString() }, status: 'approved' }),
      }).then(() => true).catch((e) => { console.warn('[avisar-tarefas] não marcou:', e?.message || e); return false; });
      if (!marcou) continue;
      const quem = t.cliente_nome ? ` · ${t.cliente_nome}` : '';
      enviados += await enviarPush({
        titulo: `⏰ Tarefa${quem}`,
        corpo: `${t.titulo || 'Tarefa agendada'} (${hora(t.data_hora)}) — toque para abrir`,
        tag: `tarefa-${t.id}`,
        phone: t.cliente_telefone || null,
        tipo: 'tarefa',
        soQuemVeMensagens: false,
        agendamentoId: t.id,
      });
    }
    return enviados;
  } catch (err) {
    console.warn('[avisar-tarefas] erro:', err?.message || err);
    return 0;
  }
}
