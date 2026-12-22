import React, { useState, useEffect, useCallback } from 'react';
import { HardDrive, AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import { GlassCard, Badge, cn } from './SharedUI';
import { supabase } from '../supabase';

// Cartão "Disco do Servidor" (Integrações → Conexões) — mostra o uso do disco da VM
// que roda o Evolution API (WhatsApp). Fonte: robozinho_knowledge, company_id 'rafa-arts',
// tipo 'disco_vm' — o vigia da VM grava uma linha por leitura com um JSON:
//   { ts, total_gb, usado_gb, livre_gb, pct,
//     partes_gb: { banco, midia, docker, logs, outros },
//     ram: { total_gb, usado_gb },
//     swap: { total_gb, usado_gb },
//     ultima_faxina: { quando, liberado_mb } | null }
// `ram` pode não existir nas linhas mais antigas — nesse caso a barra de RAM some.
// Nas partes, `banco` e `midia` são volumes DENTRO do total `docker` — por isso o
// cartão exibe o docker líquido (docker − banco − midia), pra soma fechar no usado.
// O vigia pode gravar o JSON em `conteudo` (texto) ou em `campos` (jsonb): a leitura
// tenta `conteudo` primeiro e cai pra `campos`, com parse defensivo dos dois.

interface LeituraDiscoVm {
  ts: string;
  totalGb: number;
  usadoGb: number;
  livreGb: number;
  pct: number;
  partesGb: { banco?: number; midia?: number; docker?: number; logs?: number; outros?: number } | null;
  ram: { totalGb: number; usadoGb: number } | null;
  swap: { totalGb: number; usadoGb: number } | null;
  ultimaFaxina: { quando: string; liberadoMb: number } | null;
}

const numero = (v: any): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function extrairLeitura(row: any): LeituraDiscoVm | null {
  let obj: any = null;
  const conteudo = row?.conteudo;
  if (typeof conteudo === 'string' && conteudo.trim()) {
    try { obj = JSON.parse(conteudo); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object') {
    const campos = row?.campos;
    if (campos && typeof campos === 'object') {
      obj = campos;
    } else if (typeof campos === 'string' && campos.trim()) {
      try { obj = JSON.parse(campos); } catch { obj = null; }
    }
  }
  if (!obj || typeof obj !== 'object') return null;

  const totalGb = numero(obj.total_gb);
  const usadoGb = numero(obj.usado_gb);
  if (totalGb === null || totalGb <= 0 || usadoGb === null) return null;
  const livreGb = numero(obj.livre_gb) ?? Math.max(0, totalGb - usadoGb);
  const pct = numero(obj.pct) ?? (usadoGb / totalGb) * 100;

  const partes = obj.partes_gb && typeof obj.partes_gb === 'object' ? obj.partes_gb : null;
  const ramBruta = obj.ram && typeof obj.ram === 'object' ? obj.ram : null;
  const ramTotal = ramBruta ? numero(ramBruta.total_gb) : null;
  const ramUsado = ramBruta ? numero(ramBruta.usado_gb) : null;
  const swapBruto = obj.swap && typeof obj.swap === 'object' ? obj.swap : null;
  const swapTotal = swapBruto ? numero(swapBruto.total_gb) : null;
  const swapUsado = swapBruto ? numero(swapBruto.usado_gb) : null;
  const faxina = obj.ultima_faxina && typeof obj.ultima_faxina === 'object' ? obj.ultima_faxina : null;

  return {
    ts: typeof obj.ts === 'string' && obj.ts ? obj.ts : (row?.created_at || new Date().toISOString()),
    totalGb,
    usadoGb,
    livreGb,
    pct,
    partesGb: partes
      ? {
          banco: numero(partes.banco) ?? undefined,
          midia: numero(partes.midia) ?? undefined,
          docker: numero(partes.docker) ?? undefined,
          logs: numero(partes.logs) ?? undefined,
          outros: numero(partes.outros) ?? undefined,
        }
      : null,
    ram: ramTotal !== null && ramTotal > 0 && ramUsado !== null ? { totalGb: ramTotal, usadoGb: ramUsado } : null,
    swap: swapTotal !== null && swapUsado !== null ? { totalGb: swapTotal, usadoGb: swapUsado } : null,
    ultimaFaxina:
      faxina && typeof faxina.quando === 'string' && faxina.quando && numero(faxina.liberado_mb) !== null
        ? { quando: faxina.quando, liberadoMb: numero(faxina.liberado_mb) as number }
        : null,
  };
}

const fmtGb = (v: number) => `${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`;

function tempoRelativo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return '';
  if (diff < 60000) return 'agora mesmo';
  const min = Math.floor(diff / 60000);
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h}h`;
  const d = Math.floor(h / 24);
  return `há ${d} dia${d > 1 ? 's' : ''}`;
}

const corPorPct = (pct: number) =>
  pct > 85
    ? { barra: 'bg-rose-500', texto: 'text-rose-400', badge: 'border-rose-500/30 text-rose-400' }
    : pct >= 75
      ? { barra: 'bg-amber-500', texto: 'text-amber-400', badge: 'border-amber-500/30 text-amber-400' }
      : { barra: 'bg-emerald-500', texto: 'text-emerald-400', badge: 'border-emerald-500/30 text-emerald-400' };

const PARTES: { chave: 'banco' | 'midia' | 'docker' | 'logs' | 'outros'; rotulo: string; cor: string }[] = [
  { chave: 'banco', rotulo: 'Banco de dados', cor: 'bg-sky-500' },
  { chave: 'midia', rotulo: 'Mídia do WhatsApp', cor: 'bg-violet-500' },
  { chave: 'docker', rotulo: 'Docker (imagens e sistema)', cor: 'bg-cyan-500' },
  { chave: 'logs', rotulo: 'Logs', cor: 'bg-amber-500' },
  { chave: 'outros', rotulo: 'Outros', cor: 'bg-slate-400' },
];

// Medidor no estilo "uso de armazenamento do celular": número grande, barra cheia
// na largura do cartão e o usado/total em GB — feito pra ler de relance no telefone.
const MedidorUso = ({ titulo, pct, usadoGb, totalGb }: { titulo: string; pct: number; usadoGb: number; totalGb: number }) => {
  const c = corPorPct(pct);
  const livreGb = Math.max(0, totalGb - usadoGb);
  return (
    <div className="p-4 rounded-2xl bg-white/5 border border-white/5 space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[11px] font-black uppercase tracking-widest text-white/50">{titulo}</p>
        <p className="text-[11px] text-white/40">{fmtGb(livreGb)} livres</p>
      </div>
      <p className={cn('text-4xl font-black leading-none tracking-tight', c.texto)}>
        {pct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
        <span className="text-2xl">%</span>
      </p>
      <div className="w-full h-3.5 bg-white/10 rounded-full overflow-hidden">
        <div
          className={cn('h-full rounded-full transition-all', c.barra)}
          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
        />
      </div>
      <p className="text-xs text-white/60">
        <span className="font-bold text-white/85">{fmtGb(usadoGb)}</span> de {fmtGb(totalGb)} usados
      </p>
    </div>
  );
};

export const DiscoServidorCard = () => {
  const [leituras, setLeituras] = useState<LeituraDiscoVm[] | null>(null); // null = ainda consultando
  const [recarregando, setRecarregando] = useState(false);

  const carregar = useCallback(async () => {
    const { data, error } = await supabase
      .from('robozinho_knowledge')
      .select('conteudo, campos, created_at')
      .eq('company_id', 'rafa-arts')
      .eq('tipo', 'disco_vm')
      .order('created_at', { ascending: false })
      .limit(12);
    if (error) {
      setLeituras(prev => prev ?? []);
      return;
    }
    const parsed = (data || []).map(extrairLeitura).filter((l): l is LeituraDiscoVm => !!l);
    setLeituras(parsed);
  }, []);

  useEffect(() => {
    carregar();
    // Realtime: quando o vigia grava uma leitura nova, o cartão atualiza sozinho.
    const channel = supabase
      .channel(`integracoes-disco-vm-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'robozinho_knowledge', filter: 'company_id=eq.rafa-arts' }, carregar)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [carregar]);

  const handleRecarregar = async () => {
    setRecarregando(true);
    try { await carregar(); } finally { setRecarregando(false); }
  };

  const atual = leituras && leituras.length > 0 ? leituras[0] : null;
  const historico = leituras ? [...leituras].reverse() : []; // mais antiga → mais recente
  const cores = atual ? corPorPct(atual.pct) : null;

  return (
    <GlassCard className="p-5 space-y-4 sm:col-span-2 lg:col-span-3">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-2xl flex items-center justify-center border shrink-0 text-cyan-400 bg-cyan-500/10 border-cyan-500/20">
          <HardDrive className="w-5 h-5 shrink-0" size={20} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-white truncate">Disco do Servidor</p>
          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
            {leituras === null ? (
              <Badge variant="outline">Verificando…</Badge>
            ) : !atual ? (
              <Badge variant="outline">Aguardando relatório</Badge>
            ) : (
              <Badge variant="outline" className={cores?.badge}>
                {atual.pct > 85 ? 'Disco quase cheio' : atual.pct >= 75 ? 'Atenção' : 'Saudável'}
              </Badge>
            )}
            {atual && (
              <span className="text-[10px] text-white/40">Atualizado {tempoRelativo(atual.ts)}</span>
            )}
          </div>
        </div>
        <button
          onClick={handleRecarregar}
          disabled={recarregando}
          title="Atualizar agora"
          className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-colors disabled:opacity-40 cursor-pointer shrink-0"
        >
          <RefreshCw size={13} className={recarregando ? 'animate-spin' : ''} />
        </button>
      </div>

      {leituras === null ? (
        <div className="py-6 text-center">
          <RefreshCw size={20} className="animate-spin text-cyan-400 mx-auto" />
          <p className="text-xs text-white/40 mt-3">Consultando o disco do servidor…</p>
        </div>
      ) : !atual ? (
        <div className="py-4 text-center space-y-1.5">
          <p className="text-sm font-bold text-white/70">Aguardando o primeiro relatório da VM</p>
          <p className="text-[11px] text-white/40 leading-relaxed max-w-md mx-auto">
            O vigia da VM (onde roda o WhatsApp) ainda não enviou nenhuma leitura do disco.
            Assim que o primeiro relatório chegar, o uso do disco aparece aqui.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <div className={cn('grid gap-3', atual.ram ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1')}>
              <MedidorUso titulo="Disco" pct={atual.pct} usadoGb={atual.usadoGb} totalGb={atual.totalGb} />
              {atual.ram && (
                <MedidorUso
                  titulo="Memória RAM"
                  pct={atual.ram.totalGb > 0 ? (atual.ram.usadoGb / atual.ram.totalGb) * 100 : 0}
                  usadoGb={atual.ram.usadoGb}
                  totalGb={atual.ram.totalGb}
                />
              )}
            </div>
            {atual.pct > 85 && (
              <p className="flex items-center gap-1.5 text-[11px] font-bold text-rose-400">
                <AlertTriangle size={12} className="shrink-0" />
                Disco quase cheio — o WhatsApp pode parar de receber mídia se o disco lotar.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {atual.partesGb && (
              <div className="p-3 rounded-xl bg-white/5 border border-white/5 space-y-2">
                <p className="text-[10px] font-black uppercase tracking-widest text-white/40">O que está ocupando</p>
                {PARTES.map(parte => {
                  const bruto = atual.partesGb?.[parte.chave];
                  if (bruto === undefined) return null;
                  // Banco e mídia vivem dentro do volume Docker: exibe o Docker
                  // líquido (sem banco/mídia) pra soma das partes fechar no usado.
                  const valor = parte.chave === 'docker'
                    ? Math.max(0, bruto - (atual.partesGb?.banco ?? 0) - (atual.partesGb?.midia ?? 0))
                    : bruto;
                  const pctParte = atual.totalGb > 0 ? (valor / atual.totalGb) * 100 : 0;
                  return (
                    <div key={parte.chave} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-white/60">{parte.rotulo}</span>
                        <span className="font-bold text-white/80">{fmtGb(valor)}</span>
                      </div>
                      <div className="w-full h-1.5 bg-white/5 rounded-full overflow-hidden">
                        <div className={cn('h-full rounded-full', parte.cor)} style={{ width: `${Math.min(100, pctParte)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="space-y-3">
              {atual.swap && (
                <div className="p-3 rounded-xl bg-white/5 border border-white/5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-white/60">Memória swap</span>
                    <span className="font-bold text-white/80">{fmtGb(atual.swap.usadoGb)} de {fmtGb(atual.swap.totalGb)}</span>
                  </div>
                  <div className="w-full h-1.5 bg-white/5 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full bg-teal-500"
                      style={{ width: `${atual.swap.totalGb > 0 ? Math.min(100, (atual.swap.usadoGb / atual.swap.totalGb) * 100) : 0}%` }}
                    />
                  </div>
                </div>
              )}

              {atual.ultimaFaxina && (
                <p className="flex items-start gap-1.5 text-[11px] text-white/50 leading-relaxed">
                  <Sparkles size={12} className="text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    Última faxina automática:{' '}
                    <span className="text-white/70 font-semibold">
                      {new Date(atual.ultimaFaxina.quando).toLocaleString('pt-BR')}
                    </span>{' '}
                    — liberou {atual.ultimaFaxina.liberadoMb.toLocaleString('pt-BR')} MB
                  </span>
                </p>
              )}

              {historico.length > 1 && (
                <div className="p-3 rounded-xl bg-white/5 border border-white/5 space-y-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-white/40">Últimas leituras</p>
                  <div className="flex items-end gap-1 h-14">
                    {historico.map((leitura, i) => {
                      const c = corPorPct(leitura.pct);
                      return (
                        <div
                          key={`${leitura.ts}-${i}`}
                          title={`${leitura.pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% — ${new Date(leitura.ts).toLocaleString('pt-BR')}`}
                          className={cn('flex-1 rounded-t-sm min-w-[6px]', c.barra, i === historico.length - 1 ? 'opacity-100' : 'opacity-60')}
                          style={{ height: `${Math.max(6, Math.min(100, leitura.pct))}%` }}
                        />
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-white/30">
                    <span>{new Date(historico[0].ts).toLocaleDateString('pt-BR')}</span>
                    <span>{new Date(historico[historico.length - 1].ts).toLocaleDateString('pt-BR')}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </GlassCard>
  );
};
