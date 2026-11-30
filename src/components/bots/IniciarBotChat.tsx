// Botão "Bot" no chat: inicia manualmente um bot ativo nesta conversa (como "Iniciar Salesbot" no Kommo).
import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Workflow, Loader2 } from 'lucide-react';
import { showAlert, showConfirm } from '../../lib/notify';
import { Bot, listarBots } from '../../lib/bots';

export const IniciarBotChat = ({ phone, nome, userId }: { phone?: string; nome?: string; userId?: string }) => {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [pos, setPos] = useState<{ bottom: number; left: number } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const botao = useRef<HTMLButtonElement>(null);

  const abrir = async () => {
    if (pos) { setPos(null); return; }
    const r = botao.current?.getBoundingClientRect();
    if (r) setPos({ bottom: window.innerHeight - r.top + 8, left: Math.max(12, Math.min(r.left, window.innerWidth - 260)) });
    try { setBots((await listarBots()).filter(b => b.ativo)); } catch { setBots([]); }
  };

  const iniciar = async (b: Bot) => {
    setPos(null);
    if (!phone || !(await showConfirm(`Iniciar o bot "${b.nome}" nesta conversa? Ele começa a enviar mensagens agora.`))) return;
    setEnviando(true);
    try {
      const resp = await fetch('/api/ai?rota=bot-iniciar', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({ phone, botId: b.id, nome }),
      });
      const dados = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(dados?.error || 'Não foi possível iniciar o bot.');
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível iniciar o bot.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      <button ref={botao} type="button" onClick={abrir} disabled={enviando || !phone} title="Iniciar um bot nesta conversa"
        className="text-[9.5px] font-black uppercase tracking-wider px-2 py-1 rounded-lg border bg-white/5 border-white/10 text-white/60 hover:text-white whitespace-nowrap flex items-center gap-1 shrink-0 disabled:opacity-40">
        {enviando ? <Loader2 size={11} className="animate-spin" /> : <Workflow size={11} />} Bot
      </button>
      {pos && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={() => setPos(null)} />
          <div className="fixed z-[9999] w-60 bg-slate-900 border border-white/10 rounded-2xl shadow-2xl p-1.5" style={{ bottom: pos.bottom, left: pos.left }}>
            <p className="text-[11px] text-white/50 px-2 py-1">Iniciar bot</p>
            {bots === null ? <p className="text-xs text-white/40 px-2 py-2">Carregando...</p>
              : bots.length === 0 ? <p className="text-xs text-white/40 px-2 py-2">Nenhum bot ativo. Crie em Integrações → Bots.</p>
              : bots.map(b => (
                <button key={b.id} type="button" onClick={() => iniciar(b)} className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-white/5 text-sm text-white">{b.nome}</button>
              ))}
          </div>
        </>,
        document.body
      )}
    </>
  );
};
