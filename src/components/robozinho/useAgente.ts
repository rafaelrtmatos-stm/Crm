// Estado da configuração do agente compartilhado pelas abas (carrega 1x e acompanha mudanças em tempo real).
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../supabase';
import { showAlert } from '../../lib/notify';
import { AgenteConfig, DEFAULT_AGENTE, carregarAgente, salvarAgente, mesclarAgente } from '../../lib/robozinhoAgente';

export function useAgente() {
  const [agente, setAgente] = useState<AgenteConfig>(DEFAULT_AGENTE);
  const [carregado, setCarregado] = useState(false);
  const atual = useRef<AgenteConfig>(DEFAULT_AGENTE);

  useEffect(() => {
    let vivo = true;
    carregarAgente()
      .then(a => { if (vivo) { atual.current = a; setAgente(a); } })
      .catch(err => console.error('[robozinho] erro ao carregar agente:', err))
      .finally(() => { if (vivo) setCarregado(true); });
    const canal = supabase.channel(`robozinho-agente-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'robozinho_config', filter: 'company_id=eq.rafa-arts' }, (p: any) => {
        const salvo = p?.new?.whatsapp_qr_integration?.agente;
        if (salvo) { const a = mesclarAgente(salvo); atual.current = a; setAgente(a); }
      })
      .subscribe();
    return () => { vivo = false; supabase.removeChannel(canal); };
  }, []);

  // Recebe uma função que monta a nova config a partir da atual (evita perder alteração feita em paralelo).
  const atualizar = useCallback(async (mudar: (a: AgenteConfig) => AgenteConfig) => {
    const anterior = atual.current;
    const nova = mudar(anterior);
    atual.current = nova;
    setAgente(nova);
    try {
      await salvarAgente(nova);
    } catch (err) {
      console.error('[robozinho] erro ao salvar agente:', err);
      atual.current = anterior;
      setAgente(anterior);
      showAlert('Não foi possível salvar. Tente de novo.');
    }
  }, []);

  return { agente, carregado, atualizar };
}
