// Bots rodando numa conversa (uma sessão 'bot_sessao' por bot — podem ser vários ao mesmo tempo).
// Atualiza sozinho: quando um bot chega ao fim, a sessão é apagada e ele sai da lista.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../supabase';
import { variantesTelefoneBR } from './phone';

export type BotRodando = { botId: string; nome: string; sessaoIds: string[]; desde?: string; esperando?: string | null };

const variantes = (phone?: string | null) => {
  const d = String(phone || '').replace(/\D/g, '');
  return d ? [...new Set([d, ...variantesTelefoneBR(d)].map(v => String(v).replace(/\D/g, '')).filter(Boolean))] : [];
};

const ESPERANDO: Record<string, string> = {
  resposta: 'esperando resposta', condicao: 'esperando resposta', condicoes: 'em pausa', tempo: 'em pausa', horario: 'esperando o horário',
};

export function useBotsRodando(phone?: string | null) {
  const [lista, setLista] = useState<BotRodando[]>([]);
  const chave = variantes(phone).join(',');

  const ler = useCallback(async () => {
    const vs = chave ? chave.split(',') : [];
    if (!vs.length) { setLista([]); return; }
    const { data } = await supabase.from('robozinho_knowledge').select('id,campos,created_at')
      .eq('company_id', 'rafa-arts').eq('tipo', 'bot_sessao').in('titulo', vs).order('created_at', { ascending: true });
    const porBot = new Map<string, BotRodando>();
    for (const s of (data || []) as any[]) {
      const botId = s.campos?.botId || '?';
      const atual = porBot.get(botId);
      if (atual) { atual.sessaoIds.push(s.id); continue; }
      porBot.set(botId, { botId, nome: '', sessaoIds: [s.id], desde: s.campos?.iniciadaEm || s.created_at, esperando: ESPERANDO[s.campos?.esperando?.tipo] || null });
    }
    const ids = [...porBot.keys()].filter(id => id !== '?');
    if (ids.length) {
      const { data: bots } = await supabase.from('robozinho_knowledge').select('id,titulo').in('id', ids);
      for (const b of (bots || []) as any[]) { const x = porBot.get(b.id); if (x) x.nome = b.titulo; }
    }
    setLista([...porBot.values()].map(b => ({ ...b, nome: b.nome || 'Bot' })));
  }, [chave]);

  useEffect(() => {
    ler();
    if (!chave) return;
    // Mudou alguma sessão (bot começou, esperou, terminou)? Lê de novo. Apagar não traz o tipo, então relê sempre.
    let espera: ReturnType<typeof setTimeout> | null = null;
    const reler = (p: any) => {
      if (p.eventType !== 'DELETE' && p.new?.tipo !== 'bot_sessao') return;
      if (espera) clearTimeout(espera);
      espera = setTimeout(ler, 300);
    };
    const canal = supabase.channel(`bots-rodando-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'robozinho_knowledge', filter: 'company_id=eq.rafa-arts' }, reler)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'robozinho_knowledge', filter: 'company_id=eq.rafa-arts' }, reler)
      // DELETE não aceita filtro no Supabase: escuta sem filtro (bot terminou → sessão apagada).
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'robozinho_knowledge' }, reler)
      .subscribe();
    return () => { if (espera) clearTimeout(espera); supabase.removeChannel(canal); };
  }, [chave, ler]);

  const parar = useCallback(async (b: BotRodando | BotRodando[]) => {
    const ids = (Array.isArray(b) ? b : [b]).flatMap(x => x.sessaoIds);
    if (!ids.length) return;
    const { error } = await supabase.from('robozinho_knowledge').delete().in('id', ids);
    if (error) throw error;
    setLista(l => l.filter(x => !ids.some(id => x.sessaoIds.includes(id))));
  }, []);

  return { lista, ler, parar };
}
