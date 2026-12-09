// Opções → CRM / Funis: lista dos funis com Renomear, Definir como principal e Excluir.
// Excluir é seguro: os leads do funil vão para outro funil (na etapa inicial dele) antes de apagar;
// o funil principal não pode ser excluído. Nomes quebram linha só entre palavras (nada de cortar palavra).
import React, { useEffect, useState } from 'react';
import { Pencil, Star, Trash2, Loader2, Check } from 'lucide-react';
import { supabase } from '../supabase';
import { showAlert, showPrompt } from '../lib/notify';
import { cn } from './SharedUI';
import type { Funnel } from '../types';

export const GerenciarFunis: React.FC<{
  funnels: Funnel[];
  onRecarregar: () => void;
  podeEditar: boolean;
}> = ({ funnels, onRecarregar, podeEditar }) => {
  const [contagem, setContagem] = useState<Record<string, number>>({});
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [excluindo, setExcluindo] = useState<Funnel | null>(null);
  const [destino, setDestino] = useState<string>('');

  useEffect(() => {
    let vivo = true;
    (async () => {
      const r: Record<string, number> = {};
      await Promise.all(funnels.map(async (f) => {
        const { count } = await supabase.from('leads').select('id', { count: 'exact', head: true }).eq('funnel_id', f.id);
        r[f.id] = count || 0;
      }));
      if (vivo) setContagem(r);
    })().catch(() => {});
    return () => { vivo = false; };
  }, [funnels]);

  const principal = funnels.find((f) => f.isDefault) || funnels[0];

  const renomear = async (f: Funnel) => {
    const nome = (await showPrompt('Novo nome do funil:', f.name))?.trim();
    if (!nome || nome === f.name) return;
    setOcupado(f.id);
    const { error } = await supabase.from('funnels').update({ name: nome }).eq('id', f.id);
    setOcupado(null);
    if (error) { showAlert(`Não foi possível renomear: ${error.message}`); return; }
    onRecarregar();
  };

  const definirPrincipal = async (f: Funnel) => {
    if (f.id === principal?.id) return;
    setOcupado(f.id);
    const a = await supabase.from('funnels').update({ is_default: false }).eq('company_id', 'rafa-arts').neq('id', f.id);
    const b = await supabase.from('funnels').update({ is_default: true }).eq('id', f.id);
    setOcupado(null);
    if (a.error || b.error) { showAlert(`Não foi possível definir como principal: ${(a.error || b.error)?.message}`); return; }
    showAlert(`"${f.name}" agora é o funil principal: novas conversas entram nele.`);
    onRecarregar();
  };

  const pedirExcluir = (f: Funnel) => {
    if (f.id === principal?.id) { showAlert('O funil principal não pode ser excluído. Defina outro como principal antes.'); return; }
    setDestino(principal?.id || '');
    setExcluindo(f);
  };

  const excluir = async () => {
    const f = excluindo; if (!f) return;
    const qtd = contagem[f.id] || 0;
    if (qtd > 0 && !destino) { showAlert('Escolha para qual funil vão os leads.'); return; }
    setOcupado(f.id);
    try {
      if (qtd > 0) {
        // Etapa inicial do funil de destino
        const { data: etapas, error: eEt } = await supabase.from('funnel_stages').select('id, is_initial, order').eq('funnel_id', destino).order('order', { ascending: true });
        if (eEt) throw eEt;
        const inicial = (etapas || []).find((e: any) => e.is_initial) || (etapas || [])[0];
        const { error: eMove } = await supabase.from('leads').update({ funnel_id: destino, funnel_stage_id: inicial?.id ?? null }).eq('funnel_id', f.id);
        if (eMove) throw eMove;
      }
      const { error: eSt } = await supabase.from('funnel_stages').delete().eq('funnel_id', f.id);
      if (eSt) throw eSt;
      const { error: eF } = await supabase.from('funnels').delete().eq('id', f.id);
      if (eF) throw eF;
      setExcluindo(null);
      showAlert(`Funil "${f.name}" excluído.${qtd > 0 ? ` ${qtd} lead(s) foram para "${funnels.find((x) => x.id === destino)?.name}".` : ''}`);
      onRecarregar();
    } catch (err: any) {
      showAlert(`Não foi possível excluir o funil: ${err?.message || 'erro desconhecido'}`);
      onRecarregar();
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div className="space-y-2">
      {funnels.map((f) => {
        const ehPrincipal = f.id === principal?.id;
        return (
          <div key={f.id} className={cn(
            'w-full p-3 sm:p-4 rounded-2xl border flex items-center gap-3',
            ehPrincipal ? 'bg-primary-500/15 border-primary-400/40' : 'bg-white/5 border-white/5',
          )}>
            <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: f.color || '#4cc9f0' }} />
            <div className="min-w-0 flex-1">
              {/* Quebra só entre palavras; nome comprido diminui um pouco no celular */}
              <p className="font-bold uppercase tracking-tight text-[11px] sm:text-xs text-white whitespace-normal break-normal [overflow-wrap:normal] [hyphens:none] leading-snug">{f.name}</p>
              <p className="text-[10px] text-white/50 mt-0.5">
                {ehPrincipal ? 'Principal · ' : ''}{contagem[f.id] ?? '…'} lead(s)
              </p>
            </div>
            {ocupado === f.id ? <Loader2 size={16} className="animate-spin text-white/60 shrink-0" /> : podeEditar && (
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" onClick={() => renomear(f)} title="Renomear" className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 cursor-pointer"><Pencil size={15} /></button>
                <button type="button" onClick={() => definirPrincipal(f)} title={ehPrincipal ? 'Funil principal' : 'Definir como principal'}
                  className={cn('w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer', ehPrincipal ? 'text-amber-400' : 'text-white/60 hover:text-amber-300 hover:bg-white/10')}>
                  <Star size={15} className={ehPrincipal ? 'fill-amber-400' : ''} />
                </button>
                <button type="button" onClick={() => pedirExcluir(f)} disabled={ehPrincipal} title={ehPrincipal ? 'O principal não pode ser excluído' : 'Excluir funil'}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-rose-400 hover:bg-white/10 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"><Trash2 size={15} /></button>
              </div>
            )}
          </div>
        );
      })}

      {excluindo && (
        <div className="fixed inset-0 z-[300] bg-black/70 flex items-center justify-center p-4" onClick={() => !ocupado && setExcluindo(null)}>
          <div className="w-full max-w-sm bg-slate-900 border border-white/10 rounded-2xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div>
              <p className="font-bold text-white text-base">Excluir o funil "{excluindo.name}"?</p>
              <p className="text-xs text-white/60 mt-1">
                {(contagem[excluindo.id] || 0) > 0
                  ? `Ele tem ${contagem[excluindo.id]} lead(s). Eles não serão apagados: vão para a etapa inicial do funil escolhido abaixo.`
                  : 'Ele não tem leads.'}
              </p>
            </div>
            {(contagem[excluindo.id] || 0) > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-black uppercase tracking-wider text-white/40">Mandar os leads para</p>
                {funnels.filter((x) => x.id !== excluindo.id).map((x) => (
                  <button key={x.id} type="button" onClick={() => setDestino(x.id)}
                    className={cn('w-full px-3 py-2 rounded-xl text-left text-xs font-bold flex items-center justify-between gap-2 cursor-pointer',
                      destino === x.id ? 'bg-primary-500/20 text-white border border-primary-400/50' : 'bg-white/5 text-white/70 hover:bg-white/10')}>
                    <span className="whitespace-normal break-normal">{x.name}</span>
                    {destino === x.id && <Check size={14} className="shrink-0" />}
                  </button>
                ))}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={!!ocupado} onClick={() => setExcluindo(null)} className="h-10 px-4 rounded-xl text-white/70 font-bold text-sm cursor-pointer">Cancelar</button>
              <button type="button" disabled={!!ocupado} onClick={excluir} className="h-10 px-4 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center gap-2 cursor-pointer disabled:opacity-60">
                {ocupado ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />} Excluir funil
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
