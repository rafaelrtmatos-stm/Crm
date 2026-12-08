// Status do WhatsApp nas Conversas: faixa de bolinhas no topo ("Meu status" + contatos com status
// das últimas 24h), visualizador em tela cheia e tela de postar status (texto com cor, imagem ou vídeo).
// Os status vêm ao vivo da Evolution (api/whatsapp-messages com { status: true }); "visto" fica salvo
// no aparelho (localStorage), igual ao anel verde/cinza do WhatsApp.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Plus, ChevronLeft, ChevronRight, Image as ImageIcon, Type, Send, Loader2, Reply } from 'lucide-react';
import { supabase } from '../supabase';
import { cn } from './SharedUI';

export interface StatusItem {
  id: string;
  deMim: boolean;
  telefone: string; // dígitos do autor, ou 'eu'
  nome: string | null;
  tipo: 'text' | 'image' | 'video' | 'audio';
  texto: string;
  corFundo: string | null;
  mediaUrl: string | null;
  criadoEm: string;
}

export interface GrupoStatus {
  telefone: string;
  nome: string;
  itens: StatusItem[];
  temNovo: boolean;
}

const CHAVE_VISTOS = 'crm_status_vistos';
const lerVistos = (): Set<string> => {
  try { return new Set<string>(JSON.parse(localStorage.getItem(CHAVE_VISTOS) || '[]')); } catch { return new Set<string>(); }
};
const gravarVistos = (s: Set<string>) => {
  try { localStorage.setItem(CHAVE_VISTOS, JSON.stringify([...s].slice(-500))); } catch { /* sem espaço: ignora */ }
};

export const ultimos8 = (tel: string) => String(tel || '').replace(/\D/g, '').slice(-8);

const horaRelativa = (iso: string) => {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  return `há ${Math.floor(min / 60)} h`;
};

/** Busca os status das últimas 24h e agrupa por autor. nomeDoTelefone: nome que o CRM conhece pelo telefone. */
export function useStatusWhatsApp(userId: string | undefined, ativo: boolean, nomeDoTelefone: (tel: string) => string | null) {
  const [itens, setItens] = useState<StatusItem[]>([]);
  const [vistos, setVistos] = useState<Set<string>>(lerVistos);
  const [carregando, setCarregando] = useState(false);

  const recarregar = useCallback(async () => {
    if (!userId) return;
    setCarregando(true);
    try {
      const r = await fetch('/api/whatsapp-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': userId },
        body: JSON.stringify({ status: true }),
      });
      const j = await r.json().catch(() => null);
      if (j?.ok && Array.isArray(j.status)) setItens(j.status);
    } catch { /* sem rede: mantém o que já tinha */ } finally { setCarregando(false); }
  }, [userId]);

  useEffect(() => {
    if (!ativo) return;
    recarregar();
    const t = setInterval(recarregar, 3 * 60 * 1000);
    return () => clearInterval(t);
  }, [ativo, recarregar]);

  const marcarVisto = useCallback((ids: string[]) => {
    setVistos((prev) => {
      const prox = new Set<string>(prev); ids.forEach((i) => prox.add(i)); gravarVistos(prox); return prox;
    });
  }, []);

  const grupos = useMemo(() => {
    const mapa = new Map<string, GrupoStatus>();
    for (const it of itens) {
      const chave = it.deMim ? 'eu' : it.telefone;
      const g = mapa.get(chave) || {
        telefone: chave,
        nome: it.deMim ? 'Meu status' : (nomeDoTelefone(it.telefone) || it.nome || `+${it.telefone}`),
        itens: [], temNovo: false,
      };
      g.itens.push(it);
      if (!it.deMim && !vistos.has(it.id)) g.temNovo = true;
      mapa.set(chave, g);
    }
    const meu = mapa.get('eu') || null;
    const outros = [...mapa.values()].filter((g) => g.telefone !== 'eu')
      .sort((a, b) => (Number(b.temNovo) - Number(a.temNovo))
        || (new Date(b.itens[b.itens.length - 1].criadoEm).getTime() - new Date(a.itens[a.itens.length - 1].criadoEm).getTime()));
    return { meu, outros };
  }, [itens, vistos, nomeDoTelefone]);

  // Para o anel na foto da lista de conversas: últimos 8 dígitos -> 'novo' | 'visto'
  const anelPorTelefone = useMemo(() => {
    const m = new Map<string, 'novo' | 'visto'>();
    for (const g of grupos.outros) m.set(ultimos8(g.telefone), g.temNovo ? 'novo' : 'visto');
    return m;
  }, [grupos]);

  return { grupos, anelPorTelefone, recarregar, marcarVisto, carregando };
}

const Bolinha: React.FC<{ rotulo: string; anel: 'novo' | 'visto' | 'meu'; foto?: string | null; onClick: () => void; mais?: boolean }> = ({ rotulo, anel, foto, onClick, mais }) => (
  <button type="button" onClick={onClick} className="flex flex-col items-center gap-1 w-[62px] shrink-0 cursor-pointer select-none">
    <div className={cn(
      'relative w-[56px] h-[56px] rounded-full flex items-center justify-center',
      anel === 'novo' && 'ring-[2.5px] ring-emerald-500 ring-offset-2 ring-offset-black',
      anel === 'visto' && 'ring-[2.5px] ring-slate-500 ring-offset-2 ring-offset-black',
      anel === 'meu' && 'border-2 border-dashed border-slate-500',
    )}>
      {foto
        ? <img src={foto} alt="" className="w-full h-full rounded-full object-cover" referrerPolicy="no-referrer" />
        : <div className="w-full h-full rounded-full bg-gradient-to-br from-slate-700 to-slate-900 flex items-center justify-center text-white font-bold">{rotulo.charAt(0).toUpperCase()}</div>}
      {mais && <span className="absolute -right-0.5 -bottom-0.5 w-5 h-5 rounded-full bg-emerald-500 border-2 border-black flex items-center justify-center"><Plus size={12} className="text-black stroke-[3]" /></span>}
    </div>
    <span className="text-[11px] text-slate-300 truncate max-w-[62px]">{rotulo}</span>
  </button>
);

/** Faixa no topo das Conversas. */
export const FaixaStatus: React.FC<{
  meu: GrupoStatus | null;
  outros: GrupoStatus[];
  fotoDoTelefone: (tel: string) => string | null;
  onAbrir: (g: GrupoStatus) => void;
  onPostar: () => void;
}> = ({ meu, outros, fotoDoTelefone, onAbrir, onPostar }) => (
  <div className="px-3 pb-3 flex gap-2 overflow-x-auto no-scrollbar bg-black flex-shrink-0">
    <Bolinha rotulo="Meu status" anel={meu ? 'visto' : 'meu'} mais onClick={() => (meu ? onAbrir(meu) : onPostar())} />
    {outros.map((g) => (
      <Bolinha key={g.telefone} rotulo={g.nome.split(' ')[0]} anel={g.temNovo ? 'novo' : 'visto'} foto={fotoDoTelefone(g.telefone)} onClick={() => onAbrir(g)} />
    ))}
  </div>
);

/** Visualizador em tela cheia, com barrinhas de progresso. Toque à direita/esquerda avança/volta. */
export const VisualizadorStatus: React.FC<{
  grupo: GrupoStatus;
  onFechar: () => void;
  onVisto: (ids: string[]) => void;
  onResponder?: (g: GrupoStatus) => void;
  onPostarNovo?: () => void;
}> = ({ grupo, onFechar, onVisto, onResponder, onPostarNovo }) => {
  // Começa no primeiro status ainda não visto (ou no primeiro, se todos já foram vistos).
  const [i, setI] = useState(() => Math.max(0, grupo.itens.findIndex((it) => !lerVistos().has(it.id))));
  const [prog, setProg] = useState(0);
  const pausado = useRef(false);
  const atual = grupo.itens[i];
  const duracao = atual?.tipo === 'video' ? 15000 : 6000;

  useEffect(() => { if (atual) onVisto([atual.id]); setProg(0); }, [i]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const passo = 100;
    const t = setInterval(() => {
      if (pausado.current) return;
      setProg((p) => {
        const n = p + passo / duracao;
        if (n >= 1) {
          if (i < grupo.itens.length - 1) setI(i + 1); else onFechar();
          return 0;
        }
        return n;
      });
    }, passo);
    return () => clearInterval(t);
  }, [i, duracao, grupo.itens.length, onFechar]);

  if (!atual) return null;
  return createPortal(
    <div className="fixed inset-0 z-[400] bg-black flex flex-col tela-visivel" role="dialog" aria-label="Status">
      <div className="absolute top-0 inset-x-0 z-10 p-3 pt-[max(12px,env(safe-area-inset-top))] bg-gradient-to-b from-black/70 to-transparent">
        <div className="flex gap-1 mb-3">
          {grupo.itens.map((it, k) => (
            <div key={it.id} className="h-[3px] flex-1 rounded-full bg-white/30 overflow-hidden">
              <div className="h-full bg-white" style={{ width: `${k < i ? 100 : k === i ? prog * 100 : 0}%` }} />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-white font-bold text-[15px] truncate">{grupo.nome}</div>
            <div className="text-white/70 text-xs">{horaRelativa(atual.criadoEm)}</div>
          </div>
          <button type="button" onClick={onFechar} className="w-10 h-10 rounded-full bg-black/40 flex items-center justify-center text-white cursor-pointer" title="Fechar"><X size={20} /></button>
        </div>
      </div>

      <div
        className="flex-1 flex items-center justify-center relative select-none"
        onPointerDown={() => { pausado.current = true; }}
        onPointerUp={() => { pausado.current = false; }}
        onPointerLeave={() => { pausado.current = false; }}
      >
        {atual.tipo === 'text' ? (
          <div className="w-full h-full flex items-center justify-center p-8" style={{ background: atual.corFundo || '#128c7e' }}>
            <p className="text-white text-2xl sm:text-3xl font-semibold text-center whitespace-pre-wrap leading-snug">{atual.texto}</p>
          </div>
        ) : atual.tipo === 'video' ? (
          <video key={atual.id} src={atual.mediaUrl || ''} autoPlay playsInline className="max-w-full max-h-full" />
        ) : atual.tipo === 'audio' ? (
          <audio key={atual.id} src={atual.mediaUrl || ''} autoPlay controls />
        ) : (
          <img key={atual.id} src={atual.mediaUrl || ''} alt="" className="max-w-full max-h-full object-contain" />
        )}
        <button type="button" aria-label="Anterior" onClick={() => i > 0 && setI(i - 1)} className="absolute left-0 top-0 bottom-0 w-1/3 cursor-pointer" />
        <button type="button" aria-label="Próximo" onClick={() => (i < grupo.itens.length - 1 ? setI(i + 1) : onFechar())} className="absolute right-0 top-0 bottom-0 w-1/3 cursor-pointer" />
        <span className="hidden sm:flex absolute left-3 text-white/60 pointer-events-none"><ChevronLeft size={28} /></span>
        <span className="hidden sm:flex absolute right-3 text-white/60 pointer-events-none"><ChevronRight size={28} /></span>
      </div>

      {atual.tipo !== 'text' && atual.texto && (
        <div className="absolute bottom-20 inset-x-0 px-5 text-center text-white text-[15px] drop-shadow">{atual.texto}</div>
      )}
      <div className="p-3 pb-[max(12px,env(safe-area-inset-bottom))] flex justify-center">
        {grupo.telefone === 'eu'
          ? onPostarNovo && <button type="button" onClick={onPostarNovo} className="h-11 px-5 rounded-full bg-emerald-500 text-black font-bold flex items-center gap-2 cursor-pointer"><Plus size={18} /> Novo status</button>
          : onResponder && <button type="button" onClick={() => onResponder(grupo)} className="h-11 px-5 rounded-full bg-white/15 text-white font-bold flex items-center gap-2 cursor-pointer"><Reply size={18} /> Responder</button>}
      </div>
    </div>,
    document.body,
  );
};

const CORES = ['#128c7e', '#25d366', '#dc2626', '#7c3aed', '#2563eb', '#ea580c', '#0f172a', '#db2777'];

/** Tela para postar status: texto com cor de fundo, ou imagem/vídeo com legenda. */
export const PostarStatusModal: React.FC<{ userId: string | undefined; onFechar: () => void; onPostado: () => void }> = ({ userId, onFechar, onPostado }) => {
  const [modo, setModo] = useState<'text' | 'midia'>('text');
  const [texto, setTexto] = useState('');
  const [cor, setCor] = useState(CORES[0]);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const escolher = (f: File | null) => {
    if (!f) return;
    if (!/^image\/|^video\//.test(f.type)) { setErro('Escolha uma imagem ou um vídeo.'); return; }
    if (f.size > 16 * 1024 * 1024) { setErro('Arquivo muito grande (máx. 16 MB).'); return; }
    setErro(''); setArquivo(f); setPreview(URL.createObjectURL(f)); setModo('midia');
  };

  const publicar = async () => {
    setErro('');
    if (modo === 'text' && !texto.trim()) { setErro('Escreva o texto do status.'); return; }
    if (modo === 'midia' && !arquivo) { setErro('Escolha uma imagem ou um vídeo.'); return; }
    setEnviando(true);
    try {
      let mediaUrl = '';
      let tipo: 'text' | 'image' | 'video' = 'text';
      if (modo === 'midia' && arquivo) {
        tipo = arquivo.type.startsWith('video/') ? 'video' : 'image';
        const ext = (arquivo.name.split('.').pop() || (tipo === 'video' ? 'mp4' : 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '');
        const caminho = `enviados/status/${Date.now()}.${ext}`;
        const { error } = await supabase.storage.from('whatsapp-media').upload(caminho, arquivo, { contentType: arquivo.type, upsert: false });
        if (error) throw new Error('Não foi possível subir o arquivo.');
        mediaUrl = supabase.storage.from('whatsapp-media').getPublicUrl(caminho).data.publicUrl;
      }
      const r = await fetch('/api/whatsapp-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({ status: { tipo, texto: texto.trim(), mediaUrl, corFundo: cor } }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok) throw new Error(j?.error || 'O WhatsApp não aceitou o status.');
      onPostado();
    } catch (e: any) {
      setErro(e?.message || 'Falha ao postar o status.');
    } finally { setEnviando(false); }
  };

  return createPortal(
    <div className="fixed inset-0 z-[400] bg-black/80 flex items-end sm:items-center justify-center tela-visivel area-segura-modal" onClick={onFechar}>
      <div className="w-full sm:w-[420px] bg-[#111] border border-white/10 rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3 max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-white font-extrabold text-lg">Novo status</h3>
          <button type="button" onClick={onFechar} className="w-9 h-9 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer" title="Fechar"><X size={18} /></button>
        </div>

        <div className="flex bg-white/5 rounded-xl p-1">
          <button type="button" onClick={() => setModo('text')} className={cn('flex-1 h-9 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer', modo === 'text' ? 'bg-white/15 text-white' : 'text-white/50')}><Type size={15} /> Texto</button>
          <button type="button" onClick={() => (arquivo ? setModo('midia') : inputRef.current?.click())} className={cn('flex-1 h-9 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer', modo === 'midia' ? 'bg-white/15 text-white' : 'text-white/50')}><ImageIcon size={15} /> Foto ou vídeo</button>
          <input ref={inputRef} type="file" accept="image/*,video/*" className="hidden" onChange={(e) => escolher(e.target.files?.[0] || null)} />
        </div>

        {modo === 'text' ? (
          <>
            <div className="rounded-2xl aspect-[4/5] max-h-[46vh] flex items-center justify-center p-5" style={{ background: cor }}>
              <textarea value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Digite seu status" maxLength={700}
                className="w-full h-full bg-transparent text-white text-2xl font-semibold text-center placeholder:text-white/60 outline-none resize-none flex items-center" />
            </div>
            <div className="flex gap-2 justify-center flex-wrap">
              {CORES.map((c) => (
                <button key={c} type="button" onClick={() => setCor(c)} className={cn('w-8 h-8 rounded-full cursor-pointer border-2', cor === c ? 'border-white' : 'border-transparent')} style={{ background: c }} title="Cor de fundo" />
              ))}
            </div>
          </>
        ) : (
          <>
            <button type="button" onClick={() => inputRef.current?.click()} className="rounded-2xl overflow-hidden bg-black max-h-[46vh] flex items-center justify-center cursor-pointer" title="Trocar arquivo">
              {arquivo?.type.startsWith('video/')
                ? <video src={preview || ''} className="max-h-[46vh]" muted playsInline autoPlay loop />
                : <img src={preview || ''} alt="" className="max-h-[46vh] object-contain" />}
            </button>
            <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Legenda (opcional)" maxLength={700}
              className="h-11 rounded-xl bg-white/5 border border-white/10 px-3 text-white placeholder:text-white/40 outline-none focus:border-emerald-500" />
          </>
        )}

        <p className="text-[11px] text-white/45">Vai para todos os seus contatos e some sozinho em 24 horas.</p>
        {erro && <p className="text-sm text-rose-400">{erro}</p>}
        <button type="button" disabled={enviando} onClick={publicar}
          className="h-12 rounded-xl bg-emerald-500 text-black font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60">
          {enviando ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />} Publicar status
        </button>
      </div>
    </div>,
    document.body,
  );
};
