import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, MessageSquareReply, Send } from 'lucide-react';
import { showAlert, showConfirm } from '../lib/notify';

// Painel de conexao Meta (Facebook + Instagram) da tela Integracoes.
// O token da Pagina fica SO no servidor (rota connect do api/meta.js) — aqui ele so e digitado uma vez
// (campo de senha) e nunca volta pra tela. O painel mostra: estado da conexao, qual Pagina/IG
// esta ligado, a URL + token de verificacao do webhook pra configurar no app da Meta, e a fila
// de comentarios capturados das publicacoes, com resposta inline (rota send do api/meta.js).

interface StatusMeta {
  configurado: boolean;
  pageId?: string;
  pageName?: string;
  igId?: string;
  igUsername?: string;
  origemEnv?: boolean;
  erro?: string;
  verifyToken?: string;
}

interface ComentarioMeta {
  id: string;
  rede: 'instagram' | 'facebook';
  commentId: string;
  autorNome?: string;
  texto: string;
  criadoEm?: string;
  respondido?: boolean;
  resposta?: string;
}

export const MetaConexaoPanel: React.FC<{ userId?: string }> = ({ userId }) => {
  const [status, setStatus] = useState<StatusMeta | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [token, setToken] = useState('');
  const [conectando, setConectando] = useState(false);
  const [erroForm, setErroForm] = useState('');
  const [paginas, setPaginas] = useState<{ id: string; nome: string }[] | null>(null);
  const [comentarios, setComentarios] = useState<ComentarioMeta[]>([]);
  const [respostas, setRespostas] = useState<Record<string, string>>({});
  const [respondendo, setRespondendo] = useState<string | null>(null);

  const headers = { 'Content-Type': 'application/json', 'x-user-id': userId || '' };

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const r = await fetch('/api/meta-connect?status=1', { headers });
      const j = await r.json().catch(() => ({}));
      setStatus(j);
      if (j?.configurado) {
        const rc = await fetch('/api/meta-connect?comentarios=1', { headers });
        const jc = await rc.json().catch(() => ({}));
        setComentarios(Array.isArray(jc?.comentarios) ? jc.comentarios : []);
      }
    } catch { setStatus({ configurado: false, erro: 'Falha ao consultar a conexão.' }); }
    finally { setCarregando(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => { carregar(); }, [carregar]);

  const conectar = async (pageId?: string) => {
    if (!token.trim() && !pageId) { setErroForm('Cole o token de acesso da Página.'); return; }
    setConectando(true); setErroForm('');
    try {
      const r = await fetch('/api/meta-connect', { method: 'POST', headers, body: JSON.stringify({ pageToken: token.trim(), pageId }) });
      const j = await r.json().catch(() => ({}));
      if (j?.precisaEscolher) { setPaginas(j.paginas || []); setErroForm(j.erro || 'Escolha a Página.'); return; }
      if (!r.ok || !j?.ok) throw new Error(j?.error || 'A Meta recusou o token.');
      setToken(''); setPaginas(null);
      showAlert(j.temInstagram
        ? `Conectado! Página ${j.pageName} e Instagram @${j.igUsername} ligados. As mensagens e comentários passam a chegar no CRM.`
        : `Conectado! Página ${j.pageName} ligada (Messenger). Nenhum Instagram comercial foi encontrado ligado a essa Página — o Direct fica de fora até ligar um.`);
      carregar();
    } catch (e: any) { setErroForm(e?.message || 'Falha ao conectar.'); }
    finally { setConectando(false); }
  };

  const desconectar = async () => {
    if (!(await showConfirm('Desconectar a Página? As mensagens do Messenger/Instagram param de chegar no CRM.'))) return;
    await fetch('/api/meta-connect', { method: 'DELETE', headers }).catch(() => null);
    carregar();
  };

  const responder = async (c: ComentarioMeta) => {
    const texto = (respostas[c.commentId] || '').trim();
    if (!texto) return;
    setRespondendo(c.commentId);
    try {
      const r = await fetch('/api/meta-send', { method: 'POST', headers, body: JSON.stringify({ acao: 'responderComentario', commentId: c.commentId, rede: c.rede, texto }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || 'A Meta recusou a resposta.');
      setComentarios((atual) => atual.map((x) => (x.commentId === c.commentId ? { ...x, respondido: true, resposta: texto } : x)));
      setRespostas((atual) => ({ ...atual, [c.commentId]: '' }));
    } catch (e: any) { showAlert(e?.message || 'Falha ao responder.'); }
    finally { setRespondendo(null); }
  };

  const urlWebhook = typeof window !== 'undefined' ? `${window.location.origin}/api/meta-webhook` : '/api/meta-webhook';
  const pendentes = comentarios.filter((c) => !c.respondido);

  if (carregando) {
    return <div className="py-10 text-center"><RefreshCw size={24} className="animate-spin text-primary-400 mx-auto" /><p className="text-xs text-white/40 mt-3">Consultando a conexão…</p></div>;
  }

  return (
    <div className="space-y-4 text-left py-1 max-h-[70vh] overflow-y-auto pr-1">
      {status?.configurado ? (
        <>
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center border border-emerald-500/20 bg-emerald-500/10 shrink-0">
              <CheckCircle2 size={24} className="text-emerald-400" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-white truncate">{status.pageName || 'Página conectada'}</p>
              <p className="text-xs text-white/40 truncate">
                Messenger ativo{status.igUsername ? ` · Instagram @${status.igUsername}` : ' · sem Instagram ligado à Página'}
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-white/5 border border-white/10 p-3 space-y-2">
            <p className="text-[11px] font-black uppercase tracking-widest text-white/50">Webhook (conferir no app da Meta)</p>
            <p className="text-[11px] text-white/60 break-all">URL: <span className="text-white/90">{urlWebhook}</span></p>
            <p className="text-[11px] text-white/60 break-all">Token de verificação: <span className="text-white/90">{status.verifyToken || ''}</span></p>
            <p className="text-[11px] text-white/40 leading-relaxed">Assinaturas necessárias: Página → <b>messages</b> e <b>feed</b>; Instagram → <b>messages</b> e <b>comments</b>.</p>
          </div>

          <div className="space-y-2">
            <p className="text-[11px] font-black uppercase tracking-widest text-white/50 flex items-center gap-1.5">
              <MessageSquareReply size={13} /> Comentários das publicações ({pendentes.length} sem resposta)
            </p>
            {comentarios.length === 0 ? (
              <p className="text-xs text-white/40 leading-relaxed">Nenhum comentário capturado ainda. Eles aparecem aqui assim que alguém comentar numa publicação da Página ou do Instagram.</p>
            ) : comentarios.slice(0, 20).map((c) => (
              <div key={c.commentId} className="rounded-xl bg-white/5 border border-white/10 p-3 space-y-2">
                <p className="text-xs text-white/80">
                  <span className="font-bold text-white">{c.autorNome || 'Alguém'}</span>
                  <span className="text-white/35"> · {c.rede === 'instagram' ? 'Instagram' : 'Facebook'}</span>
                </p>
                <p className="text-xs text-white/70 leading-relaxed">{c.texto}</p>
                {c.respondido ? (
                  <p className="text-[11px] text-emerald-400/90">✔ Respondido{c.resposta ? `: “${c.resposta}”` : ''}</p>
                ) : (
                  <div className="flex gap-2">
                    <input
                      value={respostas[c.commentId] || ''}
                      onChange={(e) => setRespostas((a) => ({ ...a, [c.commentId]: e.target.value }))}
                      placeholder="Escreva a resposta…"
                      className="flex-1 min-w-0 bg-black/30 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white placeholder:text-white/30 outline-none focus:border-primary-500/60"
                    />
                    <button
                      onClick={() => responder(c)}
                      disabled={respondendo === c.commentId}
                      className="shrink-0 flex items-center gap-1 px-3 py-2 rounded-lg bg-primary-500/90 hover:bg-primary-500 text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
                    >
                      <Send size={12} /> {respondendo === c.commentId ? 'Enviando…' : 'Responder'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          <button onClick={desconectar} className="text-[11px] font-black uppercase tracking-widest text-rose-400 hover:text-rose-300 block mx-auto pt-1 cursor-pointer">
            Desconectar Página
          </button>
        </>
      ) : (
        <>
          <p className="text-xs text-white/50 leading-relaxed">
            Cole o <b className="text-white/80">token de acesso da Página</b> do Facebook. Com ele, o CRM recebe e responde
            o <b className="text-white/80">Messenger</b> e o <b className="text-white/80">Direct do Instagram</b> comercial ligado à Página,
            e captura os <b className="text-white/80">comentários</b> das publicações. O token fica só no servidor — nunca aparece na tela depois de salvo.
          </p>
          {status?.erro && <p className="text-xs text-rose-400 leading-relaxed">{status.erro}</p>}
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Token de acesso da Página (EAA…)"
            autoComplete="off"
            className="w-full bg-black/30 border border-white/10 rounded-lg px-3 py-2.5 text-xs text-white placeholder:text-white/30 outline-none focus:border-primary-500/60"
          />
          {paginas && paginas.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] text-white/50 font-bold">Escolha a Página:</p>
              {paginas.map((p) => (
                <button key={p.id} onClick={() => conectar(p.id)} disabled={conectando} className="w-full text-left px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-white font-bold disabled:opacity-50 cursor-pointer">
                  {p.nome}
                </button>
              ))}
            </div>
          )}
          {erroForm && <p className="text-xs text-rose-400 leading-relaxed">{erroForm}</p>}
          <button
            onClick={() => conectar()}
            disabled={conectando}
            className="w-full py-2.5 rounded-xl bg-primary-500 hover:bg-primary-400 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50 cursor-pointer"
          >
            {conectando ? 'Conectando…' : 'Conectar Página'}
          </button>
          <p className="text-[11px] text-white/35 leading-relaxed">
            Depois de conectar, configure no app da Meta (developers.facebook.com): Webhooks com a URL
            <span className="text-white/60"> {urlWebhook} </span>
            e o token de verificação que aparece aqui depois da conexão.
          </p>
        </>
      )}
    </div>
  );
};
