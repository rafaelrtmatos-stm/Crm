// Status do WhatsApp nas Conversas: faixa de bolinhas no topo ("Meu status" + contatos com status
// das últimas 24h), visualizador em tela cheia e tela de postar status (texto com cor, imagem ou vídeo).
// Os status vêm ao vivo da Evolution (api/whatsapp-messages com { status: true }); "visto" fica salvo
// no aparelho (localStorage), igual ao anel verde/cinza do WhatsApp.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Plus, ChevronLeft, ChevronRight, Image as ImageIcon, Type, Send, Loader2, Reply, Download, Trash2, Eye, MessageCircle, CalendarClock } from 'lucide-react';
import { supabase } from '../supabase';
import { cn } from './SharedUI';
import { showAlert, showConfirm } from '../lib/notify';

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
  apagado?: boolean; // o autor apagou o status (mostrado a partir da cópia guardada no aparelho)
  // Só nos MEUS status: o CRM posta em lotes; aqui chega como uma postagem só.
  ids?: string[]; // ids de todas as cópias (uma por lote)
  postId?: string | null;
  vistos?: { telefone: string; em: string }[]; // quem viu (sem repetir)
  link?: { url: string; titulo?: string | null; descricao?: string | null; miniatura?: string | null } | null; // prévia do link
}

/** Texto com os links clicáveis (abre em outra aba). */
const TextoComLinks: React.FC<{ texto: string }> = ({ texto }) => {
  const partes = texto.split(/(https?:\/\/[^\s]+|www\.[^\s]+)/gi);
  return (
    <>
      {partes.map((p, k) => (/^(https?:\/\/|www\.)/i.test(p)
        ? <a key={k} href={/^https?:/i.test(p) ? p : `https://${p}`} target="_blank" rel="noreferrer"
            onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
            className="relative z-10 underline text-sky-200 break-all">{p}</a>
        : <React.Fragment key={k}>{p}</React.Fragment>))}
    </>
  );
};

/** Cartão da prévia do link (título, descrição e miniatura que o WhatsApp manda). */
const PreviaLink: React.FC<{ link: NonNullable<StatusItem['link']> }> = ({ link }) => {
  let dominio = '';
  try { dominio = new URL(link.url).hostname.replace(/^www\./, ''); } catch { /* */ }
  return (
    <a href={link.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
      className="relative z-10 mt-5 w-full max-w-sm flex items-stretch rounded-xl overflow-hidden bg-black/35 text-left text-white hover:bg-black/45">
      {link.miniatura && <img src={link.miniatura} alt="" className="w-24 object-cover shrink-0" />}
      <div className="min-w-0 p-3 flex flex-col justify-center gap-0.5">
        {link.titulo && <div className="font-bold text-[14px] leading-snug line-clamp-2">{link.titulo}</div>}
        {link.descricao && <div className="text-[12px] text-white/75 leading-snug line-clamp-2">{link.descricao}</div>}
        <div className="text-[11px] text-white/60 truncate">{dominio || link.url}</div>
      </div>
    </a>
  );
};

/** Busca a lista de status (já com os meus agrupados). */
export async function buscarStatusWhatsApp(userId: string): Promise<StatusItem[]> {
  const r = await fetch('/api/whatsapp-messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId }, body: JSON.stringify({ status: true }),
  });
  const j = await r.json().catch(() => null);
  return j?.ok && Array.isArray(j.status) ? j.status : [];
}

/** Apaga o meu status para todos (todas as cópias dos lotes). */
export async function apagarMeuStatus(userId: string, item: StatusItem): Promise<void> {
  const r = await fetch('/api/whatsapp-send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId },
    body: JSON.stringify({ apagarStatus: { ids: item.ids?.length ? item.ids : [item.id], postId: item.postId || null } }),
  });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.error || 'Não foi possível apagar o status.');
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

// ---- Cópia no aparelho dos status já vistos (4 horas) ----
// Guarda o status e a mídia (blob) quando você vê. Se o autor apagar, ele continua aparecendo aqui,
// marcado como "Apagado", até completar 4 horas desde que foi guardado.
const GUARDA_MS = 4 * 60 * 60 * 1000;
interface Guardado { id: string; item: StatusItem; blob: Blob | null; salvoEm: number }
const abrirBanco = (): Promise<IDBDatabase | null> => new Promise((ok) => {
  try {
    const req = indexedDB.open('crm-status', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('vistos', { keyPath: 'id' }); };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => ok(null);
  } catch { ok(null); }
});
async function lerGuardados(): Promise<Guardado[]> {
  const db = await abrirBanco(); if (!db) return [];
  return new Promise((ok) => {
    const tx = db.transaction('vistos', 'readwrite');
    const st = tx.objectStore('vistos');
    const r = st.getAll();
    r.onsuccess = () => {
      const agora = Date.now();
      const todos = (r.result || []) as Guardado[];
      todos.filter((g) => agora - g.salvoEm > GUARDA_MS).forEach((g) => st.delete(g.id)); // venceu: apaga
      ok(todos.filter((g) => agora - g.salvoEm <= GUARDA_MS));
    };
    r.onerror = () => ok([]);
  });
}
async function guardarStatus(item: StatusItem) {
  const db = await abrirBanco(); if (!db) return;
  let blob: Blob | null = null;
  if (item.mediaUrl && !item.mediaUrl.startsWith('blob:')) {
    try { const r = await fetch(item.mediaUrl); if (r.ok) blob = await r.blob(); } catch { /* sem mídia: guarda só o texto */ }
  }
  await new Promise<void>((ok) => {
    const tx = db.transaction('vistos', 'readwrite');
    const st = tx.objectStore('vistos');
    const g = st.get(item.id);
    g.onsuccess = () => {
      if (!g.result) st.put({ id: item.id, item, blob, salvoEm: Date.now() } as Guardado);
      else if (!g.result.blob && blob) st.put({ ...g.result, blob });
    };
    tx.oncomplete = () => ok(); tx.onerror = () => ok();
  });
}

/** Baixa a mídia (ou o texto) do status. No celular abre o "Compartilhar/Salvar" quando dá. */
export async function baixarStatus(item: StatusItem) {
  const nomeBase = `status-${(item.nome || item.telefone || 'contato').replace(/[^\w-]+/g, '_')}-${item.id.slice(-6)}`;
  let blob: Blob;
  if (item.tipo === 'text') {
    blob = new Blob([item.texto || ''], { type: 'text/plain' });
  } else {
    const r = await fetch(item.mediaUrl || '');
    if (!r.ok) throw new Error('A mídia não está mais disponível.');
    blob = await r.blob();
  }
  const ext = item.tipo === 'text' ? 'txt' : (blob.type.split('/')[1] || (item.tipo === 'video' ? 'mp4' : 'jpg')).split(';')[0];
  const arquivo = new File([blob], `${nomeBase}.${ext}`, { type: blob.type });
  const nav = navigator as any;
  if (window.matchMedia?.('(pointer: coarse)').matches && nav.canShare?.({ files: [arquivo] })) {
    try { await nav.share({ files: [arquivo] }); return; } catch (e: any) { if (e?.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = arquivo.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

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
  const [guardados, setGuardados] = useState<Guardado[]>([]);
  const urlsBlob = useRef<Map<string, string>>(new Map());
  const atualizarGuardados = useCallback(() => { lerGuardados().then(setGuardados); }, []);
  useEffect(() => { if (ativo) atualizarGuardados(); }, [ativo, atualizarGuardados]);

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

  // Ao ver: guarda a cópia (com a mídia) por 4 horas.
  const guardar = useCallback((item: StatusItem) => {
    if (item.deMim || item.apagado) return;
    guardarStatus(item).then(atualizarGuardados);
  }, [atualizarGuardados]);

  const marcarVisto = useCallback((ids: string[]) => {
    setVistos((prev) => {
      const prox = new Set<string>(prev); ids.forEach((i) => prox.add(i)); gravarVistos(prox); return prox;
    });
  }, []);

  // Lista final: o que veio da Evolution + cópias guardadas que sumiram de lá (apagadas pelo autor).
  const todos = useMemo(() => {
    const doServidor = new Map(itens.map((i) => [i.id, i]));
    const urlDe = (g: Guardado) => {
      if (!g.blob) return g.item.mediaUrl;
      let u = urlsBlob.current.get(g.id);
      if (!u) { u = URL.createObjectURL(g.blob); urlsBlob.current.set(g.id, u); }
      return u;
    };
    const lista = itens.map((i) => {
      if (!i.apagado) return i;
      const g = guardados.find((x) => x.id === i.id); // apagado: usa a mídia guardada (a da Evolution some)
      return g ? { ...i, mediaUrl: urlDe(g) } : i;
    });
    for (const g of guardados) {
      if (!doServidor.has(g.id)) lista.push({ ...g.item, apagado: true, mediaUrl: urlDe(g) });
    }
    return lista.sort((a, b) => new Date(a.criadoEm).getTime() - new Date(b.criadoEm).getTime());
  }, [itens, guardados]);

  const grupos = useMemo(() => {
    const mapa = new Map<string, GrupoStatus>();
    for (const it of todos) {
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
  }, [todos, vistos, nomeDoTelefone]);

  // Para o anel na foto da lista de conversas: últimos 8 dígitos -> 'novo' | 'visto'
  const anelPorTelefone = useMemo(() => {
    const m = new Map<string, 'novo' | 'visto'>();
    for (const g of grupos.outros) m.set(ultimos8(g.telefone), g.temNovo ? 'novo' : 'visto');
    return m;
  }, [grupos]);

  const removerLocal = useCallback((id: string) => setItens((prev) => prev.filter((x) => x.id !== id)), []);
  return { grupos, anelPorTelefone, recarregar, marcarVisto, guardar, carregando, removerLocal };
}

const Bolinha: React.FC<{ rotulo: string; anel: 'novo' | 'visto' | 'meu'; foto?: string | null; onClick: () => void; mais?: boolean; onMais?: () => void; apagado?: boolean }> = ({ rotulo, anel, foto, onClick, mais, onMais, apagado }) => (
  <div className="relative shrink-0">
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
      {apagado && <span className="absolute -right-0.5 -bottom-0.5 w-5 h-5 rounded-full bg-rose-600 border-2 border-black flex items-center justify-center" title="Tem status apagado"><Trash2 size={10} className="text-white" /></span>}
      {mais && !onMais && <span className="absolute -right-0.5 -bottom-0.5 w-5 h-5 rounded-full bg-emerald-500 border-2 border-black flex items-center justify-center"><Plus size={12} className="text-black stroke-[3]" /></span>}
    </div>
    <span className="text-[11px] text-slate-300 truncate max-w-[62px]">{rotulo}</span>
  </button>
  {/* "+" separado: sempre abre "postar status" (área de toque maior que o desenho) */}
  {mais && onMais && (
    <button type="button" onClick={(e) => { e.stopPropagation(); onMais(); }} title="Postar status"
      className="absolute -right-1.5 top-[26px] w-9 h-9 flex items-center justify-center cursor-pointer">
      <span className="w-6 h-6 rounded-full bg-emerald-500 border-2 border-black flex items-center justify-center"><Plus size={14} className="text-black stroke-[3]" /></span>
    </button>
  )}
  </div>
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
    <Bolinha rotulo="Meu status" anel={meu ? 'visto' : 'meu'} mais onMais={onPostar} onClick={() => (meu ? onAbrir(meu) : onPostar())} />
    {outros.map((g) => (
      <Bolinha key={g.telefone} rotulo={g.nome.split(' ')[0]} anel={g.temNovo ? 'novo' : 'visto'} foto={fotoDoTelefone(g.telefone)} apagado={g.itens.some((x) => x.apagado)} onClick={() => onAbrir(g)} />
    ))}
  </div>
);

/** Visualizador em tela cheia, com barrinhas de progresso. Toque à direita/esquerda avança/volta. */
export const VisualizadorStatus: React.FC<{
  grupo: GrupoStatus;
  onFechar: () => void;
  onVisto: (ids: string[]) => void;
  onGuardar?: (item: StatusItem) => void;
  onResponder?: (g: GrupoStatus, item?: StatusItem) => void;
  /** Acabou o último status desta pessoa: passa para o próximo contato (sem isto, fecha). */
  onProximoGrupo?: () => void;
  /** Tocou para voltar no primeiro status: volta para o contato anterior. */
  onGrupoAnterior?: () => void;
  onPostarNovo?: () => void;
  /** Meu status: apagar para todos (todas as cópias). */
  onApagar?: (item: StatusItem) => Promise<void>;
  /** Meu status: tocar em quem viu abre a conversa. */
  onConversar?: (telefone: string, nome: string) => void;
  fotoDoTelefone?: (tel: string) => string | null;
  nomeDoTelefone?: (tel: string) => string | null;
  /** Abrir direto neste status (ex.: tocou na resposta ao status). */
  inicioId?: string;
}> = ({ grupo, onFechar, onVisto, onGuardar, onResponder, onProximoGrupo, onGrupoAnterior, onPostarNovo, onApagar, onConversar, fotoDoTelefone, nomeDoTelefone, inicioId }) => {
  const [baixando, setBaixando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [vendoQuemViu, setVendoQuemViu] = useState(false);
  const [confirmandoApagar, setConfirmandoApagar] = useState(false);
  const [apagando, setApagando] = useState(false);
  // Começa no status pedido, ou no primeiro ainda não visto (ou no primeiro, se todos já foram vistos).
  const [i, setI] = useState(() => {
    const k = inicioId ? grupo.itens.findIndex((it) => it.id === inicioId || it.ids?.includes(inicioId)) : -1;
    return k >= 0 ? k : Math.max(0, grupo.itens.findIndex((it) => !lerVistos().has(it.id)));
  });
  const [prog, setProg] = useState(0);
  const pausado = useRef(false);
  // Refs para o intervalo do progresso sempre chamar a versão mais nova (ele é recriado só a cada status).
  const proxRef = useRef(onProximoGrupo); proxRef.current = onProximoGrupo;
  const antRef = useRef(onGrupoAnterior); antRef.current = onGrupoAnterior;
  const fimDoGrupo = () => { if (proxRef.current) proxRef.current(); else onFechar(); };
  const atual = grupo.itens[i];
  const duracao = atual?.tipo === 'video' ? 15000 : 6000;

  useEffect(() => { if (atual) { onVisto([atual.id]); onGuardar?.(atual); } setProg(0); setAviso(''); setVendoQuemViu(false); setConfirmandoApagar(false); }, [i]); // eslint-disable-line react-hooks/exhaustive-deps
  const ehMeu = grupo.telefone === 'eu' || !!atual?.deMim;
  const vistos = atual?.vistos || [];
  // Com a lista de quem viu ou a confirmação aberta, o status fica parado.
  useEffect(() => { pausado.current = vendoQuemViu || confirmandoApagar || apagando; }, [vendoQuemViu, confirmandoApagar, apagando]);
  const apagar = async () => {
    if (!atual || !onApagar || apagando) return;
    setApagando(true); setAviso('');
    try {
      await onApagar(atual);
      setConfirmandoApagar(false);
      if (grupo.itens.length <= 1) onFechar(); else if (i < grupo.itens.length - 1) setI(i + 1); else onFechar();
    } catch (e: any) { setAviso(e?.message || 'Não foi possível apagar.'); } finally { setApagando(false); }
  };
  const baixar = async () => {
    if (!atual || baixando) return;
    pausado.current = true; setBaixando(true); setAviso('');
    try { await baixarStatus(atual); } catch (e: any) { setAviso(e?.message || 'Não foi possível baixar.'); }
    finally { setBaixando(false); pausado.current = false; }
  };
  useEffect(() => {
    const passo = 100;
    const t = setInterval(() => {
      if (pausado.current) return;
      setProg((p) => {
        const n = p + passo / duracao;
        if (n >= 1) {
          if (i < grupo.itens.length - 1) setI(i + 1); else fimDoGrupo();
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
            <div className="text-white/70 text-xs flex items-center gap-1.5">
              {horaRelativa(atual.criadoEm)}
              {atual.apagado && <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-600/90 text-white text-[10px] font-bold"><Trash2 size={10} /> Apagado pelo contato</span>}
            </div>
          </div>
          {ehMeu && onApagar && (
            <button type="button" onClick={() => setConfirmandoApagar(true)} className="w-10 h-10 rounded-full bg-black/40 flex items-center justify-center text-white cursor-pointer" title="Apagar status">
              <Trash2 size={18} />
            </button>
          )}
          <button type="button" onClick={baixar} disabled={baixando} className="w-10 h-10 rounded-full bg-black/40 flex items-center justify-center text-white cursor-pointer disabled:opacity-60" title="Baixar">
            {baixando ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
          </button>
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
          <div className="w-full h-full flex flex-col items-center justify-center p-8" style={{ background: atual.corFundo || '#128c7e' }}>
            <p className="text-white text-2xl sm:text-3xl font-semibold text-center whitespace-pre-wrap break-words leading-snug"><TextoComLinks texto={atual.texto || ''} /></p>
            {atual.link && <PreviaLink link={atual.link} />}
          </div>
        ) : atual.tipo === 'video' ? (
          <video key={atual.id} src={atual.mediaUrl || ''} autoPlay playsInline className="max-w-full max-h-full" />
        ) : atual.tipo === 'audio' ? (
          <audio key={atual.id} src={atual.mediaUrl || ''} autoPlay controls />
        ) : (
          <img key={atual.id} src={atual.mediaUrl || ''} alt="" className="max-w-full max-h-full object-contain" />
        )}
        <button type="button" aria-label="Anterior" onClick={() => (i > 0 ? setI(i - 1) : antRef.current?.())} className="absolute left-0 top-0 bottom-0 w-1/3 cursor-pointer" />
        <button type="button" aria-label="Próximo" onClick={() => (i < grupo.itens.length - 1 ? setI(i + 1) : fimDoGrupo())} className="absolute right-0 top-0 bottom-0 w-1/3 cursor-pointer" />
        <span className="hidden sm:flex absolute left-3 text-white/60 pointer-events-none"><ChevronLeft size={28} /></span>
        <span className="hidden sm:flex absolute right-3 text-white/60 pointer-events-none"><ChevronRight size={28} /></span>
      </div>

      {aviso && <div className="absolute top-24 inset-x-0 mx-auto w-fit px-3 py-1.5 rounded-lg bg-rose-600 text-white text-sm z-20">{aviso}</div>}
      {atual.tipo !== 'text' && atual.texto && (
        <div className="absolute bottom-20 inset-x-0 px-5 text-center text-white text-[15px] drop-shadow z-10"><TextoComLinks texto={atual.texto} /></div>
      )}
      <div className="p-3 pb-[max(12px,env(safe-area-inset-bottom))] flex justify-center items-center gap-3">
        {ehMeu
          ? <>
            <button type="button" onClick={() => setVendoQuemViu(true)} className="h-11 px-5 rounded-full bg-white/15 text-white font-bold flex items-center gap-2 cursor-pointer" title="Quem viu">
              <Eye size={18} /> {vistos.length} {vistos.length === 1 ? 'visualização' : 'visualizações'}
            </button>
            {onPostarNovo && <button type="button" onClick={onPostarNovo} className="h-11 px-5 rounded-full bg-emerald-500 text-black font-bold flex items-center gap-2 cursor-pointer"><Plus size={18} /> Novo</button>}
          </>
          : onResponder && <button type="button" onClick={() => onResponder(grupo, atual)} className="h-11 px-5 rounded-full bg-white/15 text-white font-bold flex items-center gap-2 cursor-pointer"><Reply size={18} /> Responder</button>}
      </div>

      {vendoQuemViu && (
        <div className="absolute inset-0 z-30 flex flex-col justify-end bg-black/50" onClick={() => setVendoQuemViu(false)}>
          <div className="tema-proprio bg-[#111b21] text-white rounded-t-2xl max-h-[70%] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <div className="font-bold flex items-center gap-2"><Eye size={18} /> Visto por {vistos.length}</div>
              <button type="button" onClick={() => setVendoQuemViu(false)} className="w-9 h-9 rounded-full flex items-center justify-center text-white/80 cursor-pointer" title="Fechar"><X size={18} /></button>
            </div>
            <div className="overflow-y-auto">
              {vistos.length === 0 && <div className="px-4 py-8 text-center text-white/60 text-sm">Ninguém viu ainda. As visualizações aparecem aqui conforme os contatos abrem o status.</div>}
              {vistos.map((v) => {
                const nome = nomeDoTelefone?.(v.telefone) || `+${v.telefone}`;
                const foto = fotoDoTelefone?.(v.telefone) || null;
                return (
                  <button key={v.telefone} type="button" onClick={() => onConversar?.(v.telefone, nome.startsWith('+') ? '' : nome)}
                    className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white/5 text-left cursor-pointer" title="Abrir conversa">
                    {foto
                      ? <img src={foto} alt="" className="w-11 h-11 rounded-full object-cover shrink-0" referrerPolicy="no-referrer" />
                      : <div className="w-11 h-11 rounded-full bg-gradient-to-br from-slate-600 to-slate-800 flex items-center justify-center font-bold shrink-0">{nome.replace('+', '').charAt(0).toUpperCase()}</div>}
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold truncate">{nome}</div>
                      <div className="text-xs text-white/60">{horaRelativa(v.em)}</div>
                    </div>
                    <MessageCircle size={18} className="text-emerald-400 shrink-0" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {confirmandoApagar && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6">
          <div className="tema-proprio bg-[#111b21] text-white rounded-2xl p-5 w-full max-w-sm">
            <div className="font-bold text-lg mb-1">Apagar este status?</div>
            <p className="text-sm text-white/70 mb-4">Ele será apagado para todos os contatos.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmandoApagar(false)} disabled={apagando} className="h-10 px-4 rounded-full text-emerald-400 font-bold cursor-pointer">Cancelar</button>
              <button type="button" onClick={apagar} disabled={apagando} className="h-10 px-4 rounded-full bg-rose-600 text-white font-bold flex items-center gap-2 cursor-pointer disabled:opacity-60">
                {apagando ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />} Apagar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
};

// Converte foto (inclusive HEIC no iPhone) para JPEG de até 1920 px.
async function paraJpeg(arquivo: File): Promise<Blob> {
  const url = URL.createObjectURL(arquivo);
  try {
    const img = await new Promise<HTMLImageElement>((ok, falha) => { const i = new Image(); i.onload = () => ok(i); i.onerror = falha; i.src = url; });
    const escala = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * escala); c.height = Math.round(img.naturalHeight * escala);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((ok, falha) => c.toBlob((b) => (b ? ok(b) : falha(new Error('sem imagem'))), 'image/jpeg', 0.85));
  } finally { URL.revokeObjectURL(url); }
}

/** Mede a duração (segundos) de um vídeo local, sem subir nada; null se o navegador não conseguir ler. */
function duracaoDoVideo(f: File): Promise<number | null> {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(f);
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.onloadedmetadata = () => { const d = v.duration; URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? d : null); };
      v.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      v.src = url;
    } catch { resolve(null); }
  });
}

const CORES = ['#128c7e', '#25d366', '#dc2626', '#7c3aed', '#2563eb', '#ea580c', '#0f172a', '#db2777'];

/** Tela para postar status: texto com cor de fundo, ou imagem/vídeo com legenda. */
// ---------- Agendar status ----------
export interface StatusAgendado {
  id: string; quando: string; estado: 'pendente' | 'postando' | 'postado' | 'falhou'; erro?: string | null;
  st: { tipo: 'text' | 'image' | 'video' | 'audio'; texto?: string; mediaUrl?: string; corFundo?: string | null };
  total?: number; lotes?: number;
}

export async function chamarAgendaStatus(userId: string | undefined, corpo: Record<string, any>) {
  const r = await fetch('/api/whatsapp-send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
    body: JSON.stringify({ statusAgenda: corpo }),
  });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.error || 'Falha no agendamento.');
  return j;
}

const doisDig = (n: number) => String(n).padStart(2, '0');
/** "2026-12-10T09:00" (hora local) para o <input type="datetime-local"> */
export const paraInputLocal = (d: Date) => `${d.getFullYear()}-${doisDig(d.getMonth() + 1)}-${doisDig(d.getDate())}T${doisDig(d.getHours())}:${doisDig(d.getMinutes())}`;
export const textoQuando = (d: Date) => {
  const hoje = new Date(); const amanha = new Date(); amanha.setDate(hoje.getDate() + 1);
  const hora = `${doisDig(d.getHours())}:${doisDig(d.getMinutes())}`;
  if (d.toDateString() === hoje.toDateString()) return `hoje às ${hora}`;
  if (d.toDateString() === amanha.toDateString()) return `amanhã às ${hora}`;
  return `${d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })} às ${hora}`;
};
/** Opções rápidas de horário (só as que ainda não passaram). */
export function opcoesRapidas(): { rotulo: string; quando: Date }[] {
  const agora = new Date();
  const em = (dias: number, h: number, m = 0) => { const d = new Date(); d.setDate(d.getDate() + dias); d.setHours(h, m, 0, 0); return d; };
  const umaHora = new Date(agora.getTime() + 60 * 60000); umaHora.setMinutes(Math.ceil(umaHora.getMinutes() / 5) * 5, 0, 0);
  const lista = [
    { rotulo: 'Daqui a 1 hora', quando: umaHora },
    { rotulo: 'Hoje às 12:00', quando: em(0, 12) },
    { rotulo: 'Hoje às 18:00', quando: em(0, 18) },
    { rotulo: 'Hoje às 20:00', quando: em(0, 20) },
    { rotulo: 'Amanhã às 9:00', quando: em(1, 9) },
    { rotulo: 'Amanhã às 12:00', quando: em(1, 12) },
    { rotulo: 'Amanhã às 18:00', quando: em(1, 18) },
  ];
  return lista.filter((o) => o.quando.getTime() > agora.getTime() + 20 * 60000);
}

/** Escolher o horário: opções rápidas + "Escolher dia e hora". */
export const EscolherHorario: React.FC<{ valor: Date | null; onMudar: (d: Date | null) => void }> = ({ valor, onMudar }) => {
  const [livre, setLivre] = useState(false);
  const rapidas = opcoesRapidas();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {rapidas.map((o) => {
          const sel = !livre && valor && Math.abs(valor.getTime() - o.quando.getTime()) < 60000;
          return (
            <button key={o.rotulo} type="button" onClick={() => { setLivre(false); onMudar(o.quando); }}
              className={cn('h-8 px-3 rounded-full text-[12px] font-bold cursor-pointer border', sel ? 'bg-emerald-500 text-black border-emerald-500' : 'bg-white/5 text-white/80 border-white/10 hover:bg-white/10')}>
              {o.rotulo}
            </button>
          );
        })}
        <button type="button" onClick={() => { setLivre(true); if (!valor) { const d = new Date(Date.now() + 2 * 3600000); d.setMinutes(0, 0, 0); onMudar(d); } }}
          className={cn('h-8 px-3 rounded-full text-[12px] font-bold cursor-pointer border', livre ? 'bg-emerald-500 text-black border-emerald-500' : 'bg-white/5 text-white/80 border-white/10 hover:bg-white/10')}>
          Escolher dia e hora
        </button>
      </div>
      {livre && (
        <input type="datetime-local" value={valor ? paraInputLocal(valor) : ''} min={paraInputLocal(new Date())}
          onChange={(e) => onMudar(e.target.value ? new Date(e.target.value) : null)}
          className="h-11 rounded-xl bg-white/5 border border-white/10 px-3 text-white outline-none focus:border-emerald-500 [color-scheme:dark]" />
      )}
    </div>
  );
};

const ROTULO_ESTADO: Record<StatusAgendado['estado'], { t: string; c: string }> = {
  pendente: { t: 'Agendado', c: 'bg-sky-500/20 text-sky-300' },
  postando: { t: 'Postando…', c: 'bg-amber-500/20 text-amber-300' },
  postado: { t: 'Postado', c: 'bg-emerald-500/20 text-emerald-300' },
  falhou: { t: 'Falhou', c: 'bg-rose-500/20 text-rose-300' },
};

/** Miniatura de um status (texto colorido, foto ou vídeo). */
export const MiniaturaStatus: React.FC<{ st: StatusAgendado['st']; className?: string }> = ({ st, className }) => (
  st.tipo === 'text'
    ? <div className={cn('rounded-lg flex items-center justify-center p-1 text-[8px] leading-tight text-white text-center overflow-hidden', className)} style={{ background: st.corFundo || '#128c7e' }}>{(st.texto || '').slice(0, 40)}</div>
    : st.tipo === 'video'
      ? <video src={st.mediaUrl} muted playsInline className={cn('rounded-lg object-cover bg-black', className)} />
      : <img src={st.mediaUrl} alt="" className={cn('rounded-lg object-cover bg-black', className)} />
);

/** Lista dos status agendados, com Remarcar e Cancelar. */
export const ListaStatusAgendados: React.FC<{ userId: string | undefined; onFechar: () => void }> = ({ userId, onFechar }) => {
  const [itens, setItens] = useState<StatusAgendado[] | null>(null);
  const [erro, setErro] = useState('');
  const [remarcando, setRemarcando] = useState<string | null>(null);
  const [novoQuando, setNovoQuando] = useState<Date | null>(null);
  const carregar = useCallback(() => {
    chamarAgendaStatus(userId, { acao: 'listar' }).then((j) => setItens(j.itens || [])).catch((e) => setErro(e.message));
  }, [userId]);
  useEffect(() => { carregar(); }, [carregar]);
  const cancelar = async (it: StatusAgendado) => {
    if (!(await showConfirm('Cancelar este status agendado?'))) return;
    try { await chamarAgendaStatus(userId, { acao: 'cancelar', id: it.id }); carregar(); } catch (e: any) { showAlert(e.message); }
  };
  const salvarRemarcar = async (it: StatusAgendado) => {
    if (!novoQuando) return;
    try { await chamarAgendaStatus(userId, { acao: 'alterar', id: it.id, quando: novoQuando.toISOString() }); setRemarcando(null); carregar(); } catch (e: any) { showAlert(e.message); }
  };
  const futuros = (itens || []).filter((x) => x.estado !== 'postado' || new Date(x.quando).getTime() > Date.now() - 24 * 3600000);
  return createPortal(
    <div className="fixed inset-0 z-[410] bg-black/80 flex items-end sm:items-center justify-center tela-visivel area-segura-modal" onClick={onFechar}>
      <div className="tema-proprio w-full sm:w-[440px] bg-[#111] border border-white/10 rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3 max-h-[88vh]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-white font-extrabold text-lg flex items-center gap-2"><CalendarClock size={19} /> Status agendados</h3>
          <button type="button" onClick={onFechar} className="w-9 h-9 rounded-full bg-white/10 text-white flex items-center justify-center cursor-pointer" title="Fechar"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto flex flex-col gap-2">
          {itens === null && !erro && <div className="py-8 flex justify-center"><Loader2 className="animate-spin text-white/60" /></div>}
          {erro && <p className="text-sm text-rose-400">{erro}</p>}
          {itens && futuros.length === 0 && <p className="text-sm text-white/55 py-6 text-center">Nenhum status agendado.</p>}
          {futuros.map((it) => {
            const est = ROTULO_ESTADO[it.estado] || ROTULO_ESTADO.pendente;
            const editavel = it.estado === 'pendente' || it.estado === 'falhou';
            return (
              <div key={it.id} className="rounded-2xl bg-white/5 border border-white/10 p-2.5 flex flex-col gap-2">
                <div className="flex items-center gap-3">
                  <MiniaturaStatus st={it.st} className="w-12 h-14 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-white font-bold text-[14px] first-letter:uppercase">{textoQuando(new Date(it.quando))}</div>
                    <div className="text-white/55 text-[12px] truncate">{it.st.texto || (it.st.tipo === 'video' ? 'Vídeo' : 'Foto')}</div>
                    {it.erro && <div className="text-rose-300 text-[11px]">{it.erro}</div>}
                  </div>
                  <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0', est.c)}>{est.t}</span>
                </div>
                {editavel && (remarcando === it.id ? (
                  <div className="flex flex-col gap-2">
                    <EscolherHorario valor={novoQuando} onMudar={setNovoQuando} />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setRemarcando(null)} className="h-9 px-3 rounded-full text-white/70 text-sm font-bold cursor-pointer">Voltar</button>
                      <button type="button" disabled={!novoQuando} onClick={() => salvarRemarcar(it)} className="h-9 px-4 rounded-full bg-emerald-500 text-black text-sm font-bold cursor-pointer disabled:opacity-50">{it.estado === 'falhou' ? 'Tentar de novo' : 'Salvar horário'}</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => { setRemarcando(it.id); setNovoQuando(new Date(it.quando)); }} className="h-8 px-3 rounded-full bg-white/10 text-white text-[12px] font-bold cursor-pointer">{it.estado === 'falhou' ? 'Remarcar / tentar de novo' : 'Remarcar'}</button>
                    <button type="button" onClick={() => cancelar(it)} className="h-8 px-3 rounded-full bg-rose-600/80 text-white text-[12px] font-bold cursor-pointer">Cancelar</button>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export const PostarStatusModal: React.FC<{ userId: string | undefined; onFechar: () => void; onPostado: () => void; quandoInicial?: Date | null }> = ({ userId, onFechar, onPostado, quandoInicial = null }) => {
  const [agendar, setAgendar] = useState<boolean>(!!quandoInicial);
  const [quando, setQuando] = useState<Date | null>(quandoInicial);
  const [vendoAgendados, setVendoAgendados] = useState(false);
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
    if (!/^image\/|^video\//.test(f.type) && !/\.(jpe?g|png|heic|heif|webp|mp4|mov|m4v)$/i.test(f.name)) { setErro('Escolha uma imagem ou um vídeo.'); return; }
    setErro(''); setArquivo(f); setPreview(URL.createObjectURL(f)); setModo('midia');
    // Aviso (não bloqueia): .mov do iPhone é o formato que o WhatsApp mais recusa em status via Evolution.
    if (/\.mov$/i.test(f.name) || f.type === 'video/quicktime') setErro('Aviso: vídeo .mov do iPhone pode ser recusado pelo WhatsApp. Se a postagem falhar, exporte o vídeo como MP4 e tente de novo.');
  };

  const publicar = async () => {
    setErro('');
    if (modo === 'text' && !texto.trim()) { setErro('Escreva o texto do status.'); return; }
    if (modo === 'midia' && !arquivo) { setErro('Escolha uma imagem ou um vídeo.'); return; }
    if (agendar && (!quando || quando.getTime() < Date.now() + 60000)) { setErro('Escolha um horário no futuro.'); return; }
    setEnviando(true);
    try {
      let mediaUrl = '';
      let tipo: 'text' | 'image' | 'video' = 'text';
      if (modo === 'midia' && arquivo) {
        tipo = arquivo.type.startsWith('video/') || /\.(mp4|mov|m4v|3gp)$/i.test(arquivo.name) ? 'video' : 'image';
        // Foto: sempre vira JPEG (até 1920 px). Assim foto do iPhone (HEIC) ou muito pesada sobe sem erro
        // e o WhatsApp aceita. Vídeo sobe como está.
        let corpo: Blob = arquivo;
        let tipoConteudo = arquivo.type || (tipo === 'video' ? 'video/mp4' : 'image/jpeg');
        let ext = tipo === 'video' ? ((arquivo.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4') : 'jpg';
        if (tipo === 'image') {
          const jpeg = await paraJpeg(arquivo).catch(() => null);
          if (jpeg) { corpo = jpeg; tipoConteudo = 'image/jpeg'; ext = 'jpg'; }
        }
        if (tipo === 'video') {
          if (corpo.size > 50 * 1024 * 1024) throw new Error('Vídeo muito grande (máx. 50 MB). Grave um vídeo mais curto.');
          // Confere a DURAÇÃO antes de subir: status de vídeo no WhatsApp é de até 60 segundos.
          // Sem isso, o vídeo longo subia e era recusado sem explicação nenhuma.
          const dur = await duracaoDoVideo(arquivo).catch(() => null);
          if (dur != null && dur > 61) throw new Error(`Esse vídeo tem ${Math.round(dur)} segundos — status de vídeo é de até 60 segundos. Corte o vídeo e tente de novo.`);
        }
        const caminho = `status/enviados/${Date.now()}.${ext}`;
        const { error } = await supabase.storage.from('whatsapp-media').upload(caminho, corpo, { contentType: tipoConteudo, upsert: false });
        if (error) {
          console.error('Upload do status falhou:', error);
          const msg = String((error as any)?.message || '');
          throw new Error(/size|large|exceed/i.test(msg) ? 'Arquivo grande demais para subir. Tente um menor.'
            : /mime|type/i.test(msg) ? `Esse tipo de arquivo não é aceito (${tipoConteudo}).`
            : `Não foi possível subir o arquivo. ${msg}`.trim());
        }
        mediaUrl = supabase.storage.from('whatsapp-media').getPublicUrl(caminho).data.publicUrl;
      }
      if (agendar && quando) {
        await chamarAgendaStatus(userId, { acao: 'agendar', quando: quando.toISOString(), st: { tipo, texto: texto.trim(), mediaUrl, corFundo: cor } });
        showAlert(`Status agendado para ${textoQuando(quando)}. Ele sai sozinho, mesmo com o CRM fechado.`);
        onPostado();
        return;
      }
      const r = await fetch('/api/whatsapp-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({ status: { tipo, texto: texto.trim(), mediaUrl, corFundo: cor } }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok) throw new Error(j?.error || 'O WhatsApp não aceitou o status.');
      const partes: string[] = [];
      if (j.lotes > 1) partes.push(`Status publicado! Vai chegando aos ${j.total} contatos em ${j.lotes} lotes (cerca de ${j.lotes} min).`);
      if (j.aviso) partes.push(String(j.aviso));
      if (partes.length) showAlert(partes.join('\n'));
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
          <button type="button" onClick={() => setVendoAgendados(true)} className="ml-auto mr-2 h-9 px-3 rounded-full bg-white/10 text-white text-[12px] font-bold flex items-center gap-1.5 cursor-pointer" title="Ver status agendados"><CalendarClock size={15} /> Agendados</button>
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

        <div className="flex bg-white/5 rounded-xl p-1">
          <button type="button" onClick={() => setAgendar(false)} className={cn('flex-1 h-9 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer', !agendar ? 'bg-white/15 text-white' : 'text-white/50')}><Send size={14} /> Postar agora</button>
          <button type="button" onClick={() => { setAgendar(true); if (!quando) setQuando(opcoesRapidas()[0]?.quando || null); }} className={cn('flex-1 h-9 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer', agendar ? 'bg-white/15 text-white' : 'text-white/50')}><CalendarClock size={15} /> Agendar</button>
        </div>
        {agendar && <EscolherHorario valor={quando} onMudar={setQuando} />}

        <p className="text-[11px] text-white/45">Vai para todos os seus contatos aos poucos (em lotes, um por minuto). Só vê quem tem o seu número salvo. Some sozinho em 24 horas.{agendar ? ' Agendado, sai sozinho na hora marcada, mesmo com o CRM fechado.' : ''}</p>
        {erro && <p className="text-sm text-rose-400">{erro}</p>}
        <button type="button" disabled={enviando} onClick={publicar}
          className="h-12 rounded-xl bg-emerald-500 text-black font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60">
          {enviando ? <Loader2 size={18} className="animate-spin" /> : agendar ? <CalendarClock size={18} /> : <Send size={18} />}
          {agendar ? (quando ? `Agendar para ${textoQuando(quando)}` : 'Agendar status') : 'Publicar status'}
        </button>
      </div>
      {vendoAgendados && <ListaStatusAgendados userId={userId} onFechar={() => setVendoAgendados(false)} />}
    </div>,
    document.body,
  );
};
