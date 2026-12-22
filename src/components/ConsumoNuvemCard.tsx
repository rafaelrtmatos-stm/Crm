import React, { useState, useEffect, useCallback } from 'react';
import { Cloud, RefreshCw, AlertTriangle, Triangle, Database, CalendarDays } from 'lucide-react';
import { GlassCard, Badge, cn } from './SharedUI';
import { supabase } from '../supabase';

// Cartão "Consumo — Vercel e Supabase" (Integrações → Conexões, ao lado do "Disco
// do Servidor") — mostra o consumo do ciclo atual da hospedagem (Vercel) e do
// banco/arquivos (Supabase), pra enxergar a folga dos planos gratuitos antes de
// estourar. A leitura é SOB DEMANDA no servidor (POST /api/consumo-nuvem, que usa
// tokens guardados só lá — o navegador nunca vê token nenhum):
//   - ao abrir, o cartão mostra a ÚLTIMA leitura gravada em robozinho_knowledge
//     (company_id 'rafa-arts', tipo 'consumo_nuvem') e pede uma leitura nova;
//   - sem token configurado no servidor, o endpoint responde configurado:false e
//     o cartão mostra o estado vazio (ou a última leitura antiga, com a data dela);
//   - métrica sem limite conhecido aparece só com o valor absoluto; a barra só
//     aparece quando o servidor confirmou o plano e mandou o limite junto.
// O painel obedece ao CICLO DO RAFAEL (começa dia 21, fecha dia 20): o servidor
// devolve a janela vigente em `ciclo.rotulo` ("21/12 a 20/01") e as métricas da
// Vercel já vêm como consumo do ciclo (campo `base: 'ciclo'`), medidas contra a
// cota na barra. Quando ainda não há leitura de referência pro delta, a métrica
// mantém o valor do período da Vercel com o selo discreto da fonte
// ("desde a 1ª leitura do painel"). Os tamanhos do Supabase são foto atual.

type UnidadeConsumo = 'GB' | 'GB-h' | 'min' | 'bytes' | 'contagem';

interface MetricaConsumo {
  chave: string;
  rotulo: string;
  valor: number;
  unidade: UnidadeConsumo;
  limite: number | null;
  limiteRotulo: string | null;
  base: 'ciclo' | 'periodo' | null; // 'ciclo' = já é consumo do ciclo do Rafael
}

interface FonteConsumo {
  configurado: boolean;
  erro: string | null;
  plano: string | null;
  periodoInicio: string | null;
  periodoFim: string | null;
  periodoRotulo: string | null;
  selo: string | null; // aviso discreto (ex.: valores ainda do período da Vercel)
  metricas: MetricaConsumo[];
  projetoNome?: string;
  projetoStatus?: string;
  desatualizada?: boolean; // só do front: leitura nova falhou, exibindo a última boa
}

interface LeituraConsumo {
  atualizadoEm: string;
  cicloRotulo: string | null; // janela do ciclo do Rafael, ex.: "21/12 a 20/01"
  vercel: FonteConsumo;
  supabase: FonteConsumo;
}

const numero = (v: any): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function normalizarFonte(raw: any): FonteConsumo {
  const metricasBrutas = Array.isArray(raw?.metricas) ? raw.metricas : [];
  const metricas: MetricaConsumo[] = metricasBrutas
    .map((m: any) => {
      const valor = numero(m?.valor);
      if (valor === null || typeof m?.rotulo !== 'string' || !m.rotulo) return null;
      const unidade: UnidadeConsumo = ['GB', 'GB-h', 'min', 'bytes', 'contagem'].includes(m?.unidade) ? m.unidade : 'contagem';
      return {
        chave: typeof m?.chave === 'string' ? m.chave : m.rotulo,
        rotulo: m.rotulo,
        valor,
        unidade,
        limite: numero(m?.limite),
        limiteRotulo: typeof m?.limiteRotulo === 'string' && m.limiteRotulo ? m.limiteRotulo : null,
        base: m?.base === 'ciclo' || m?.base === 'periodo' ? m.base : null,
      } as MetricaConsumo;
    })
    .filter((m: MetricaConsumo | null): m is MetricaConsumo => !!m);
  return {
    configurado: raw?.configurado === true,
    erro: typeof raw?.erro === 'string' && raw.erro ? raw.erro : null,
    plano: typeof raw?.plano === 'string' && raw.plano ? raw.plano : null,
    periodoInicio: typeof raw?.periodoInicio === 'string' ? raw.periodoInicio : null,
    periodoFim: typeof raw?.periodoFim === 'string' ? raw.periodoFim : null,
    periodoRotulo: typeof raw?.periodoRotulo === 'string' ? raw.periodoRotulo : null,
    selo: typeof raw?.selo === 'string' && raw.selo ? raw.selo : null,
    metricas,
    projetoNome: typeof raw?.projetoNome === 'string' ? raw.projetoNome : undefined,
    projetoStatus: typeof raw?.projetoStatus === 'string' ? raw.projetoStatus : undefined,
  };
}

function extrairLeitura(row: any): LeituraConsumo | null {
  let obj: any = null;
  const conteudo = row?.conteudo;
  if (typeof conteudo === 'string' && conteudo.trim()) {
    try { obj = JSON.parse(conteudo); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object') {
    const campos = row?.campos;
    if (campos && typeof campos === 'object') obj = campos;
    else if (typeof campos === 'string' && campos.trim()) {
      try { obj = JSON.parse(campos); } catch { obj = null; }
    }
  }
  if (!obj || typeof obj !== 'object' || !obj.vercel || !obj.supabase) return null;
  return {
    atualizadoEm: typeof obj.atualizadoEm === 'string' && obj.atualizadoEm ? obj.atualizadoEm : (row?.created_at || new Date().toISOString()),
    cicloRotulo: typeof obj.ciclo?.rotulo === 'string' && obj.ciclo.rotulo ? obj.ciclo.rotulo : null,
    vercel: normalizarFonte(obj.vercel),
    supabase: normalizarFonte(obj.supabase),
  };
}

// Quando a leitura nova de uma fonte falha (erro e nenhuma métrica), mantém as
// métricas da leitura anterior em vez de esvaziar a seção — marcando como antiga.
function mesclarFonte(antiga: FonteConsumo | undefined, nova: FonteConsumo): FonteConsumo {
  if (nova.erro && nova.metricas.length === 0 && antiga && antiga.metricas.length > 0) {
    return { ...antiga, erro: nova.erro, desatualizada: true };
  }
  return nova;
}

const corPorPct = (pct: number) =>
  pct > 85
    ? { barra: 'bg-rose-500', texto: 'text-rose-400' }
    : pct >= 75
      ? { barra: 'bg-amber-500', texto: 'text-amber-400' }
      : { barra: 'bg-emerald-500', texto: 'text-emerald-400' };

function fmtBytes(v: number): string {
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB'];
  let valor = v;
  let i = 0;
  while (valor >= 1024 && i < unidades.length - 1) { valor /= 1024; i += 1; }
  return `${valor.toLocaleString('pt-BR', { minimumFractionDigits: i === 0 ? 0 : 1, maximumFractionDigits: 1 })} ${unidades[i]}`;
}

function fmtValor(valor: number, unidade: UnidadeConsumo): string {
  if (unidade === 'bytes') return fmtBytes(valor);
  if (unidade === 'contagem') return Math.round(valor).toLocaleString('pt-BR');
  if (unidade === 'min') return `${Math.round(valor).toLocaleString('pt-BR')} min`;
  return `${valor.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} ${unidade}`;
}

function carimbo(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `Atualizado em ${data} ${hora}`;
}

const ROTULO_PLANO: Record<string, string> = {
  hobby: 'Plano Hobby',
  free: 'Plano Free',
  pro: 'Plano Pro',
  team: 'Plano Team',
  enterprise: 'Plano Enterprise',
};

const LinhaMetrica = ({ metrica }: { metrica: MetricaConsumo }) => {
  const pct = metrica.limite && metrica.limite > 0 ? (metrica.valor / metrica.limite) * 100 : null;
  const cores = pct !== null ? corPorPct(pct) : null;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-white/60">{metrica.rotulo}</span>
        <span className={cn('font-bold', cores ? cores.texto : 'text-white/85')}>
          {fmtValor(metrica.valor, metrica.unidade)}
          {pct !== null && (
            <span className="text-white/40 font-semibold">
              {' '}de {fmtValor(metrica.limite as number, metrica.unidade)}
            </span>
          )}
        </span>
      </div>
      {pct !== null && cores && (
        <>
          <div className="w-full h-1.5 bg-white/5 rounded-full overflow-hidden">
            <div className={cn('h-full rounded-full', cores.barra)} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
          </div>
          <p className="text-[10px] text-white/35">
            {pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%{metrica.limiteRotulo ? ` — ${metrica.limiteRotulo}` : ''}
          </p>
        </>
      )}
    </div>
  );
};

const SecaoFonte = ({ titulo, icone, fonte }: { titulo: string; icone: React.ReactNode; fonte: FonteConsumo }) => {
  const periodoVercel = fonte.periodoInicio && fonte.periodoFim
    ? `Ciclo de ${new Date(fonte.periodoInicio).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} a ${new Date(fonte.periodoFim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`
    : null;
  return (
    <div className="p-4 rounded-2xl bg-white/5 border border-white/5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-white/50">
          {icone}
          {titulo}
        </p>
        <div className="flex items-center gap-1.5 flex-wrap justify-end">
          {fonte.projetoStatus === 'ACTIVE_HEALTHY' && (
            <Badge variant="outline" className="border-emerald-500/30 text-emerald-400">Projeto ativo</Badge>
          )}
          {fonte.projetoStatus === 'PAUSED' && (
            <Badge variant="outline" className="border-amber-500/30 text-amber-400">Projeto pausado</Badge>
          )}
          {fonte.plano && (
            <Badge variant="outline">{ROTULO_PLANO[fonte.plano] || `Plano ${fonte.plano}`}</Badge>
          )}
        </div>
      </div>

      {(periodoVercel || fonte.periodoRotulo) && (
        <p className="text-[10px] text-white/35 -mt-1">{periodoVercel || fonte.periodoRotulo}</p>
      )}

      {fonte.selo && (
        <p className="text-[10px] text-white/35 italic -mt-1">{fonte.selo}</p>
      )}

      {!fonte.configurado ? (
        <p className="text-[11px] text-white/40 leading-relaxed">Leitura não configurada neste servidor.</p>
      ) : fonte.metricas.length > 0 ? (
        <div className="space-y-2.5">
          {fonte.metricas.map(m => <LinhaMetrica key={m.chave} metrica={m} />)}
        </div>
      ) : (
        <p className="text-[11px] text-white/40 leading-relaxed">Nenhuma métrica retornada agora.</p>
      )}

      {fonte.desatualizada && (
        <p className="flex items-center gap-1.5 text-[11px] font-bold text-amber-400">
          <AlertTriangle size={12} className="shrink-0" />
          Não foi possível atualizar agora — exibindo a última leitura.
        </p>
      )}
      {!fonte.desatualizada && fonte.erro && fonte.configurado && (
        <p className="flex items-center gap-1.5 text-[11px] font-bold text-amber-400">
          <AlertTriangle size={12} className="shrink-0" />
          {fonte.erro}
        </p>
      )}
    </div>
  );
};

export const ConsumoNuvemCard = ({ userId }: { userId?: string | null }) => {
  const [leitura, setLeitura] = useState<LeituraConsumo | null>(null); // null = ainda consultando
  const [cicloRotulo, setCicloRotulo] = useState<string | null>(null); // vem em toda resposta, mesmo sem token
  const [configurado, setConfigurado] = useState<boolean | null>(null); // null = ainda não consultou o servidor
  const [atualizando, setAtualizando] = useState(false);
  const [falhou, setFalhou] = useState(false);

  const carregarLocal = useCallback(async () => {
    const { data, error } = await supabase
      .from('robozinho_knowledge')
      .select('conteudo, campos, created_at')
      .eq('company_id', 'rafa-arts')
      .eq('tipo', 'consumo_nuvem')
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || data.length === 0) return;
    const parsed = extrairLeitura(data[0]);
    if (parsed) setLeitura(prev => prev ?? parsed);
  }, []);

  const atualizar = useCallback(async () => {
    setAtualizando(true);
    try {
      const resp = await fetch('/api/consumo-nuvem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: '{}',
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data) throw new Error('falha na consulta');
      setConfigurado(data.configurado === true);
      if (typeof data.ciclo?.rotulo === 'string' && data.ciclo.rotulo) setCicloRotulo(data.ciclo.rotulo);
      setFalhou(false);
      if (data.configurado && data.vercel && data.supabase) {
        const nova: LeituraConsumo = {
          atualizadoEm: typeof data.atualizadoEm === 'string' ? data.atualizadoEm : new Date().toISOString(),
          cicloRotulo: typeof data.ciclo?.rotulo === 'string' && data.ciclo.rotulo ? data.ciclo.rotulo : null,
          vercel: normalizarFonte(data.vercel),
          supabase: normalizarFonte(data.supabase),
        };
        setLeitura(prev => prev
          ? { atualizadoEm: nova.atualizadoEm, cicloRotulo: nova.cicloRotulo ?? prev.cicloRotulo, vercel: mesclarFonte(prev.vercel, nova.vercel), supabase: mesclarFonte(prev.supabase, nova.supabase) }
          : nova);
      }
    } catch {
      setFalhou(true);
    } finally {
      setAtualizando(false);
    }
  }, [userId]);

  useEffect(() => {
    carregarLocal();
    atualizar();
    // Realtime: quando uma leitura nova é gravada (por este ou outro aparelho), atualiza.
    const channel = supabase
      .channel(`integracoes-consumo-nuvem-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'robozinho_knowledge', filter: 'company_id=eq.rafa-arts' }, carregarLocal)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [carregarLocal, atualizar]);

  const semConfiguracao = configurado === false && !leitura;
  const consultando = leitura === null && configurado === null;

  return (
    <GlassCard className="p-5 space-y-4 sm:col-span-2 lg:col-span-3">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-2xl flex items-center justify-center border shrink-0 text-sky-400 bg-sky-500/10 border-sky-500/20">
          <Cloud className="w-5 h-5 shrink-0" size={20} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-white truncate">Consumo — Vercel e Supabase</p>
          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
            {consultando ? (
              <Badge variant="outline">Verificando…</Badge>
            ) : semConfiguracao ? (
              <Badge variant="outline">Não configurado</Badge>
            ) : leitura ? (
              <Badge variant="outline" className="border-emerald-500/30 text-emerald-400">Monitorando</Badge>
            ) : (
              <Badge variant="outline">Sem leitura</Badge>
            )}
            {leitura && (
              <span className="text-[10px] text-white/40">{carimbo(leitura.atualizadoEm)}</span>
            )}
          </div>
        </div>
        <button
          onClick={atualizar}
          disabled={atualizando}
          title="Atualizar agora"
          className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-colors disabled:opacity-40 cursor-pointer shrink-0"
        >
          <RefreshCw size={13} className={atualizando ? 'animate-spin' : ''} />
        </button>
      </div>

      {(cicloRotulo || leitura?.cicloRotulo) && (
        <p className="flex items-center gap-1.5 text-[11px] font-bold text-white/50 -mt-1">
          <CalendarDays size={12} className="shrink-0" />
          Ciclo: {cicloRotulo || leitura?.cicloRotulo}
        </p>
      )}

      {consultando ? (
        <div className="py-6 text-center">
          <RefreshCw size={20} className="animate-spin text-sky-400 mx-auto" />
          <p className="text-xs text-white/40 mt-3">Consultando o consumo da Vercel e do Supabase…</p>
        </div>
      ) : semConfiguracao ? (
        <div className="py-4 text-center space-y-1.5">
          <p className="text-sm font-bold text-white/70">Monitoramento de consumo ainda não configurado</p>
          <p className="text-[11px] text-white/40 leading-relaxed max-w-md mx-auto">
            A leitura automática do consumo da Vercel e do Supabase ainda não foi ativada neste servidor.
            Quando for ativada, o uso do ciclo aparece aqui — com a folga de cada plano.
          </p>
        </div>
      ) : !leitura ? (
        <div className="py-4 text-center space-y-1.5">
          <p className="text-sm font-bold text-white/70">Não foi possível consultar o consumo agora</p>
          <p className="text-[11px] text-white/40 leading-relaxed max-w-md mx-auto">
            Toque no botão de atualizar, no alto do cartão, pra tentar de novo.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <SecaoFonte titulo="Vercel" icone={<Triangle size={12} className="text-white/50" />} fonte={leitura.vercel} />
            <SecaoFonte titulo="Supabase" icone={<Database size={12} className="text-white/50" />} fonte={leitura.supabase} />
          </div>
          {falhou && (
            <p className="flex items-center gap-1.5 text-[11px] text-white/40">
              <AlertTriangle size={12} className="shrink-0" />
              A última tentativa de atualização falhou — exibindo a leitura mais recente guardada.
            </p>
          )}
        </>
      )}
    </GlassCard>
  );
};
