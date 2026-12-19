// Configurações → Notificações: "Avisar com o CRM fechado" (notificação push) neste aparelho.
// Pede permissão, inscreve o aparelho (pushManager) e manda para o servidor (api/_lib/push.js).
// iPhone: só funciona com o CRM instalado na Tela de Início (Compartilhar → Adicionar à Tela de Início).
import React, { useEffect, useState } from 'react';
import { BellRing, Loader2, Smartphone } from 'lucide-react';
import { showAlert } from '../lib/notify';
import { usuarioPodeVerMensagens } from './NotificacaoPendenteBanner';

const ehIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent);
const instaladoNaTela = () => (window.matchMedia?.('(display-mode: standalone)').matches) || (navigator as any).standalone === true;
const suportado = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const base64ParaBytes = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const bruto = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...bruto].map(c => c.charCodeAt(0)));
};

async function chamar(rota: string, userId: string, corpo: any = {}) {
  const r = await fetch(`/api/ai?rota=${rota}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-id': userId }, body: JSON.stringify(corpo) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.error || 'Falha na notificação.');
  return d;
}

export const NotificacaoPushCard = ({ user }: { user: any }) => {
  const [ativo, setAtivo] = useState<boolean | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    if (!suportado()) { setAtivo(false); return; }
    navigator.serviceWorker.ready.then(reg => reg.pushManager.getSubscription()).then(s => setAtivo(!!s)).catch(() => setAtivo(false));
  }, []);

  const ativar = async () => {
    if (!user?.id) return;
    if (ehIOS() && !instaladoNaTela()) {
      showAlert('No iPhone, a notificação com o CRM fechado só funciona com o CRM instalado na Tela de Início:\n\n1. Abra o CRM no Safari\n2. Toque em Compartilhar (quadrado com seta)\n3. "Adicionar à Tela de Início"\n4. Abra o CRM pelo ícone novo e ative aqui de novo.');
      return;
    }
    if (!suportado()) { showAlert('Este navegador não aceita notificação com o CRM fechado.'); return; }
    setOcupado(true);
    try {
      const permissao = await Notification.requestPermission();
      if (permissao !== 'granted') throw new Error('A permissão de notificação foi negada. Libere nas configurações do navegador/celular para este site.');
      const { chave, configurado } = await chamar('push-chave', user.id);
      if (!configurado || !chave) throw new Error('A notificação push ainda não foi configurada no servidor.');
      const reg = await navigator.serviceWorker.ready;
      const atual = await reg.pushManager.getSubscription();
      const inscricao = atual || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ParaBytes(chave) });
      await chamar('push-inscrever', user.id, {
        inscricao: inscricao.toJSON(), userNome: user?.name || '', podeVerMensagens: usuarioPodeVerMensagens(user), ehAdmin: !!user?.isAdmin,
        aparelho: `${ehIOS() ? 'iPhone' : /Android/i.test(navigator.userAgent) ? 'Android' : 'Computador'} · ${navigator.userAgent.slice(0, 80)}`,
      });
      setAtivo(true);
      await chamar('push-teste', user.id, { endpoint: inscricao.endpoint }).catch(() => null);
      showAlert('Pronto! Este aparelho vai avisar mensagens e ligações mesmo com o CRM fechado. Enviamos uma notificação de teste.');
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível ativar.');
    } finally { setOcupado(false); }
  };

  const desativar = async () => {
    setOcupado(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const s = await reg.pushManager.getSubscription();
      if (s) { await chamar('push-cancelar', user.id, { endpoint: s.endpoint }).catch(() => null); await s.unsubscribe(); }
      setAtivo(false);
    } finally { setOcupado(false); }
  };

  const testar = async () => {
    setOcupado(true);
    try {
      const s = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      const d = await chamar('push-teste', user.id, { endpoint: s?.endpoint });
      showAlert(d?.ok ? 'Notificação de teste enviada. Ela deve aparecer em alguns segundos.' : 'Não chegou em nenhum aparelho. Desative e ative de novo.');
    } catch (err: any) { showAlert(err?.message || 'Falha no teste.'); } finally { setOcupado(false); }
  };

  return (
    <div className="p-4 bg-emerald-500/5 border border-emerald-500/25 rounded-2xl space-y-3">
      <div className="flex items-start gap-3">
        <BellRing size={18} className="text-emerald-300 shrink-0 mt-0.5" />
        <div className="flex-1">
          <h4 className="font-bold text-white text-sm">Avisar com o CRM fechado (este aparelho)</h4>
          <p className="text-xs text-white/50 mt-0.5">Mensagens de clientes e ligações no WhatsApp chegam como notificação do celular/computador, mesmo com o CRM fechado.</p>
          {ehIOS() && !instaladoNaTela() && (
            <p className="text-[11px] text-amber-200/80 mt-1.5 flex items-center gap-1"><Smartphone size={11} /> No iPhone, instale o CRM na Tela de Início e ative por lá.</p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ativo ? (
          <>
            <span className="h-9 px-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs font-bold flex items-center">Ativado neste aparelho</span>
            <button type="button" onClick={testar} disabled={ocupado} className="h-9 px-3 rounded-xl bg-white/5 border border-white/10 text-white/80 text-xs font-bold hover:bg-white/10">Enviar teste</button>
            <button type="button" onClick={desativar} disabled={ocupado} className="h-9 px-3 rounded-xl bg-white/5 border border-white/10 text-white/50 text-xs font-bold hover:text-rose-300">Desativar</button>
          </>
        ) : (
          <button type="button" onClick={ativar} disabled={ocupado || ativo === null}
            className="h-9 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black uppercase tracking-wider flex items-center gap-1.5">
            {ocupado ? <Loader2 size={13} className="animate-spin" /> : <BellRing size={13} />} Ativar neste aparelho
          </button>
        )}
      </div>
    </div>
  );
};
