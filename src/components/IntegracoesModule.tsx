import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Plug, Bot, MessageCircle, Facebook, Instagram, QrCode, Hash, RefreshCw, CheckCircle2, Smile, Zap, Upload, Clock, Users, Workflow, CalendarClock } from 'lucide-react';
import { GlassCard, Badge, Modal, GoogleLogo, cn } from './SharedUI';
import { RobozinhoRafaModule } from './RobozinhoRafaModule';
import { BotsModule } from './bots/BotsModule';
import { FigurinhasManager } from './FigurinhasManager';
import { QuickRepliesManager } from './QuickRepliesManager';
import { AgendaCentral } from './AgendaCentral';
import { MetaConexaoPanel } from './MetaConexaoPanel';
import { DiscoServidorCard } from './DiscoServidorCard';
import { GoogleContactsSyncModal } from './GoogleContactsSyncModal';
import { getSavedGoogleAccount, getGoogleSyncConfig, exportContactsToGoogle } from '../lib/googleContacts';
import { Company, AppUser } from '../types';
import { supabase } from '../supabase';
import { showConfirm, showAlert } from '../lib/notify';

// Página "Integrações" — reúne num só lugar as conexões com canais externos
// (WhatsApp conectado via Evolution API, Google Contatos via Google People API,
// Facebook/Instagram em breve), o Robozinho Rafa e a gestão de Figurinhas do WhatsApp.

type IntegracoesTab = 'conexoes' | 'robozinho_rafa' | 'bots' | 'figurinhas' | 'mensagens_rapidas' | 'agendamento';

interface CanalConexao {
  id: string;
  nome: string;
  icon: any;
  cor: string;
  descricao: string;
  implementado: boolean;
}

interface StatusMetaResumo {
  configurado: boolean;
  igId?: string;
  igUsername?: string;
}

type EstadoVerificacaoConexao = 'verificando' | 'conectado' | 'desconectado' | 'indefinido';

const CANAIS: CanalConexao[] = [
  { id: 'whatsapp', nome: 'WhatsApp', icon: MessageCircle, cor: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', descricao: 'Receba e envie mensagens do WhatsApp direto no Funil de Atendimento.', implementado: true },
  { id: 'google_contacts', nome: 'Google Contatos', icon: GoogleLogo, cor: 'bg-white/10 border-white/20 text-white', descricao: 'Sincronize clientes e telefones automaticamente com a sua conta Google.', implementado: true },
  { id: 'facebook', nome: 'Facebook', icon: Facebook, cor: 'text-blue-400 bg-blue-500/10 border-blue-500/20', descricao: 'Conecte a página do Facebook para responder mensagens por aqui.', implementado: true },
  { id: 'instagram', nome: 'Instagram', icon: Instagram, cor: 'text-pink-400 bg-pink-500/10 border-pink-500/20', descricao: 'Conecte o Instagram Direct para centralizar o atendimento.', implementado: true },
];

export const IntegracoesModule = ({ currentCompany, user }: { currentCompany: Company | null; user: AppUser | null }) => {
  const [tab, setTab] = useState<IntegracoesTab>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('rpro_integracoes_tab');
      if (saved && (saved === 'conexoes' || saved === 'robozinho_rafa' || saved === 'bots' || saved === 'figurinhas' || saved === 'mensagens_rapidas' || saved === 'agendamento')) {
        return saved as IntegracoesTab;
      }
    }
    return 'conexoes';
  });

  useEffect(() => {
    // Ao montar ou receber foco, checa se há uma sub-aba alvo gravada (ex: mensagens_rapidas)
    const saved = localStorage.getItem('rpro_integracoes_tab');
    if (saved && (saved === 'conexoes' || saved === 'robozinho_rafa' || saved === 'bots' || saved === 'figurinhas' || saved === 'mensagens_rapidas' || saved === 'agendamento')) {
      setTab(saved as IntegracoesTab);
    }

    const handleSwitch = (e: any) => {
      const target = e?.detail || localStorage.getItem('rpro_integracoes_tab');
      if (target && (target === 'conexoes' || target === 'robozinho_rafa' || target === 'bots' || target === 'figurinhas' || target === 'mensagens_rapidas' || target === 'agendamento')) {
        setTab(target as IntegracoesTab);
      }
    };
    window.addEventListener('open-integracoes-tab', handleSwitch);
    return () => window.removeEventListener('open-integracoes-tab', handleSwitch);
  }, []);

  const handleTabChange = (newTab: IntegracoesTab) => {
    setTab(newTab);
    if (typeof window !== 'undefined') {
      localStorage.setItem('rpro_integracoes_tab', newTab);
    }
  };
  const [canalSelecionado, setCanalSelecionado] = useState<CanalConexao | null>(null);
  const [isGoogleSyncModalOpen, setIsGoogleSyncModalOpen] = useState(false);
  const [googleAccount, setGoogleAccount] = useState(() => getSavedGoogleAccount());
  const [googleSyncConfig, setGoogleSyncConfig] = useState(() => getGoogleSyncConfig());
  const [salvandoGoogleDireto, setSalvandoGoogleDireto] = useState(false);

  // Atualiza dados da conta Google ao reabrir/focar
  useEffect(() => {
    setGoogleAccount(getSavedGoogleAccount());
    setGoogleSyncConfig(getGoogleSyncConfig());
  }, [isGoogleSyncModalOpen]);

  const handleSalvarNoGoogleDireto = async () => {
    if (!googleAccount) {
      setIsGoogleSyncModalOpen(true);
      return;
    }
    setSalvandoGoogleDireto(true);
    try {
      const res = await exportContactsToGoogle(currentCompany?.id);
      showAlert(`Concluído! ${res.exported} novo(s) contato(s) salvo(s) na sua conta Google.`);
      setGoogleAccount(getSavedGoogleAccount());
    } catch (err: any) {
      showAlert(`Erro ao salvar no Google: ${err?.message || 'Falha de conexão'}`);
    } finally {
      setSalvandoGoogleDireto(false);
    }
  };

  // --- Status da conexao do WhatsApp (lido do Supabase, atualizado pelo webhook) ---
  // `null` significa "ainda nao verificado": a lista nao pode afirmar desconexao antes
  // de a primeira consulta voltar (era a causa do selo piscar como nao conectado).
  const [whatsappStatus, setWhatsappStatus] = useState<string | null>(null);
  const [whatsappVerificacaoFalhou, setWhatsappVerificacaoFalhou] = useState(false);
  useEffect(() => {
    const loadStatus = async () => {
      const { data, error } = await supabase.from('robozinho_config').select('whatsapp_connection_status').eq('company_id', 'rafa-arts').maybeSingle();
      if (error) {
        setWhatsappVerificacaoFalhou(true);
        return;
      }
      setWhatsappVerificacaoFalhou(false);
      setWhatsappStatus(data?.whatsapp_connection_status || 'close');
    };
    loadStatus();
    const channel = supabase.channel(`integracoes-whatsapp-status-${Math.random().toString(36).slice(2)}`).on('postgres_changes', { event: '*', schema: 'public', table: 'robozinho_config', filter: `company_id=eq.rafa-arts` }, loadStatus).subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);
  const whatsappConectado = whatsappStatus === 'open';

  // --- Status real da conexao Meta (Facebook + Instagram) ---
  // A lista usa a MESMA consulta de status do MetaConexaoPanel
  // (`GET /api/meta-connect?status=1`). Antes, Facebook/Instagram nem entravam no
  // calculo de `conectado` da lista e ficavam sempre como "Nao conectado".
  const [metaStatus, setMetaStatus] = useState<StatusMetaResumo | null>(null);
  const [metaEstado, setMetaEstado] = useState<EstadoVerificacaoConexao>('verificando');
  const carregarStatusMeta = useCallback(async () => {
    setMetaEstado('verificando');
    try {
      const resp = await fetch('/api/meta-connect?status=1', { headers: { 'x-user-id': user?.id || '' } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || typeof data?.configurado !== 'boolean') {
        throw new Error('Resposta de status da Meta invalida.');
      }
      setMetaStatus(data as StatusMetaResumo);
      setMetaEstado(data.configurado ? 'conectado' : 'desconectado');
    } catch {
      // Falha de consulta nao e desconexao: mantem o selo neutro.
      setMetaStatus(null);
      setMetaEstado('indefinido');
    }
  }, [user?.id]);

  useEffect(() => {
    carregarStatusMeta();
  }, [carregarStatusMeta]);

  // Ao fechar o detalhe da Meta, consulta de novo: conectar/desconectar no painel
  // precisa refletir na lista sem recarregar a pagina. Nao ha polling continuo.
  const canalMetaAnteriorRef = useRef<string | null>(null);
  useEffect(() => {
    if (canalSelecionado?.id === 'facebook' || canalSelecionado?.id === 'instagram') {
      canalMetaAnteriorRef.current = canalSelecionado.id;
      return;
    }
    if (!canalSelecionado && canalMetaAnteriorRef.current) {
      canalMetaAnteriorRef.current = null;
      carregarStatusMeta();
    }
  }, [canalSelecionado, carregarStatusMeta]);

  const metaFacebookConectado = metaEstado === 'conectado' && !!metaStatus?.configurado;
  const metaInstagramConectado = metaFacebookConectado && !!(metaStatus?.igId || metaStatus?.igUsername);

  // --- QR Code (busca ao abrir o modal, e fica consultando o status a cada 4s até conectar) ---
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);
  const [desconectando, setDesconectando] = useState(false);
  const [importando, setImportando] = useState(false);
  const [progressoImport, setProgressoImport] = useState<{ atual: number; total: number; ultimoChat?: string } | null>(null);
  const cancelarImportRef = useRef(false);

  const handleImportarHistorico = async () => {
    if (!(await showConfirm('Isso vai importar TODAS as conversas e mensagens já existentes no WhatsApp conectado (pode ser bastante coisa e demorar vários minutos). Quer continuar?'))) return;
    setImportando(true);
    cancelarImportRef.current = false;
    let cursor = 0;
    try {
      while (!cancelarImportRef.current) {
        const resp = await fetch('/api/whatsapp-import-history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': user?.id || '' },
          body: JSON.stringify({ cursor }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Falha na importação.');
        setProgressoImport({ atual: data.proximoCursor, total: data.total, ultimoChat: data.processado?.chat });
        if (data.concluido) break;
        cursor = data.proximoCursor;
      }
    } catch (err: any) {
      showAlert(`A importação parou no meio do caminho: ${err.message || 'erro desconhecido'}. Pode tentar de novo — o que já foi importado não duplica.`);
    } finally {
      setImportando(false);
    }
  };

  const handleDesconectar = async () => {
    if (!(await showConfirm('Desconectar esse número do WhatsApp? Você vai precisar escanear o QR Code de novo pra reconectar (com o mesmo número ou outro).'))) return;
    setQrError(null);
    setDesconectando(true);
    try {
      const resp = await fetch('/api/whatsapp-connect', { method: 'DELETE', headers: { 'x-user-id': user?.id || '' } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setQrError(data.error || 'Não foi possível desconectar.');
        return;
      }
      setQrCode(null);
      setPairingCode(null);
      // Atualiza a tela na hora, sem esperar o round-trip do Supabase Realtime — assim fica
      // claro de imediato que desconectou, em vez de a tela continuar "achando" que segue conectado.
      setWhatsappVerificacaoFalhou(false);
      setWhatsappStatus('close');
    } catch (err) {
      setQrError('Falha de conexão ao tentar desconectar.');
    } finally {
      setDesconectando(false);
    }
  };

  const [qrError, setQrError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // --- Conexao por codigo de pareamento (alternativa ao QR): o usuario informa o numero e a
  // Evolution devolve um codigo pra ele digitar no WhatsApp do celular (Aparelhos conectados >
  // Conectar com numero de telefone). Serve quando o QR nao pega (camera, outro aparelho etc).
  // O poll de status de 5s continua valendo pros dois modos: conectou, o modal percebe sozinho. ---
  const [modoConexao, setModoConexao] = useState<'qr' | 'codigo'>('qr');
  const [numeroTelefone, setNumeroTelefone] = useState('');
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [loadingCodigo, setLoadingCodigo] = useState(false);
  const [codigoError, setCodigoError] = useState<string | null>(null);
  // Espelho do modo em ref pro intervalo de renovacao do QR saber se pode rodar: no modo
  // "codigo" ele NAO pode pedir QR novo, senao a Evolution cancela o codigo de pareamento
  const modoConexaoRef = useRef<'qr' | 'codigo'>('qr');
  useEffect(() => { modoConexaoRef.current = modoConexao; }, [modoConexao]);
  // Fechou o modal, volta tudo pro padrao (QR) pra proxima abertura comecar limpa
  useEffect(() => {
    if (!canalSelecionado) { setModoConexao('qr'); setPairingCode(null); setCodigoError(null); }
  }, [canalSelecionado]);

  const [verificandoStatus, setVerificandoStatus] = useState(false);
  const handleVerificarStatusAgora = async () => {
    setVerificandoStatus(true);
    try {
      const resp = await fetch('/api/whatsapp-connect?status=1', { headers: { 'x-user-id': user?.id || '' } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error('Falha ao verificar status do WhatsApp.');
      setWhatsappVerificacaoFalhou(false);
      setWhatsappStatus(data.status || 'close');
    } catch (err) {
      setWhatsappVerificacaoFalhou(true);
      console.error('Falha ao verificar status:', err);
    } finally {
      setVerificandoStatus(false);
    }
  };

  // --- Reiniciar a conexao (restart da instancia, sem desconectar o numero) — destrava o
  // socket quando ele fica zumbi (consta conectado mas nao recebe) ou preso em "connecting".
  // Antes esse restart so era possivel por fora do CRM (SSH/manager da Evolution). ---
  const [reiniciando, setReiniciando] = useState(false);
  const [reiniciarError, setReiniciarError] = useState<string | null>(null);
  const handleReiniciarConexao = async () => {
    if (!(await showConfirm('Reiniciar a conexão do WhatsApp? Leva cerca de 30 segundos e NÃO desconecta o número — a sessão fica salva. Use quando as mensagens pararem de chegar ou a conexão travar.'))) return;
    setReiniciarError(null);
    setReiniciando(true);
    try {
      const resp = await fetch('/api/whatsapp-connect?reiniciar=1', { method: 'POST', headers: { 'x-user-id': user?.id || '' } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setReiniciarError(data.error || 'Não foi possível reiniciar a conexão.');
        return;
      }
      // Atualiza o status na tela na hora: se o restart restabeleceu, volta a mostrar
      // conectado; se a instancia ficou desconectada, o fluxo de QR/codigo assume sozinho
      await handleVerificarStatusAgora();
    } catch (err) {
      setReiniciarError('Falha de conexão ao tentar reiniciar.');
    } finally {
      setReiniciando(false);
    }
  };

  const buscarQrCode = async () => {
    setLoadingQr(true);
    setQrError(null);
    try {
      const resp = await fetch('/api/whatsapp-connect', { headers: { 'x-user-id': user?.id || '' } });
      const data = await resp.json();
      if (!resp.ok) { setQrError(data.error || 'Não foi possível gerar o QR Code.'); return; }
      setQrCode(data.qrCode || null);
    } catch (err) {
      setQrError('Falha de conexão ao buscar o QR Code.');
    } finally {
      setLoadingQr(false);
    }
  };

  // Mascara simples do campo de numero: agrupa DDI + DDD + numero enquanto digita
  // (ex.: 5593992332012 vira "+55 (93) 99233-2012"). So exibicao — o envio usa os digitos puros.
  const formatarNumeroTelefone = (valor: string) => {
    const d = valor.replace(/\D/g, '').slice(0, 13);
    if (d.length <= 2) return d;
    if (d.length <= 4) return `+${d.slice(0, 2)} ${d.slice(2)}`;
    const ddi = d.slice(0, 2);
    const ddd = d.slice(2, 4);
    const resto = d.slice(4);
    const corte = resto.length > 8 ? 5 : 4;
    const parte1 = resto.slice(0, corte);
    const parte2 = resto.slice(corte);
    return `+${ddi} (${ddd}) ${parte1}${parte2 ? `-${parte2}` : ''}`;
  };

  // Codigo de pareamento vem da Evolution com ou sem traco — exibe sempre em dois blocos
  const formatarPairingCode = (codigo: string) => {
    const limpo = codigo.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    return limpo.length > 4 ? `${limpo.slice(0, 4)}-${limpo.slice(4)}` : limpo;
  };

  const buscarCodigoPareamento = async () => {
    const digitos = numeroTelefone.replace(/\D/g, '');
    if (digitos.length < 12 || digitos.length > 13) {
      setCodigoError('Informe o número completo, com código do país (55) e DDD — só números.');
      return;
    }
    setLoadingCodigo(true);
    setCodigoError(null);
    try {
      const resp = await fetch(`/api/whatsapp-connect?numero=${digitos}`, { headers: { 'x-user-id': user?.id || '' } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) { setPairingCode(null); setCodigoError(data.error || 'Não foi possível gerar o código.'); return; }
      if (data.pairingCode) {
        setPairingCode(data.pairingCode);
      } else if (data.status === 'open') {
        setPairingCode(null);
        setCodigoError('Esse número já está conectado. Se quiser conectar outro número, desconecte o atual primeiro.');
      } else {
        setPairingCode(null);
        setCodigoError('A Evolution não devolveu um código agora. Aguarde alguns segundos e tente de novo.');
      }
    } catch (err) {
      setCodigoError('Falha de conexão ao gerar o código.');
    } finally {
      setLoadingCodigo(false);
    }
  };

  const trocarModoConexao = (modo: 'qr' | 'codigo') => {
    setModoConexao(modo);
    // Voltou pro QR: limpa o erro do codigo e busca um QR fresco (o anterior pode ter vencido
    // enquanto o usuario estava no modo codigo, com a renovacao automatica pausada)
    if (modo === 'qr') { setCodigoError(null); buscarQrCode(); }
  };

  useEffect(() => {
    if (canalSelecionado?.id !== 'whatsapp') return;
    if (whatsappStatus === null) return; // primeiro confirma o estado real; nao gera QR por suposicao
    if (whatsappConectado) return; // ja conectado, nao precisa de QR
    buscarQrCode();
    // Fica consultando o status a cada 4s — assim que o celular escanear, whatsappStatus
    // vira 'open' sozinho (via Realtime, atualizado pelo webhook) e fecha o modal
    // Renova o QR a cada 15s — o QR do Baileys costuma expirar perto dos 20s, então
    // com 20s o usuário frequentemente escaneava uma imagem já vencida ("QR code inválido").
    // No modo "codigo" a renovacao fica pausada: pedir um QR novo cancelaria o codigo de
    // pareamento que o usuario esta digitando no celular.
    pollRef.current = setInterval(() => { if (modoConexaoRef.current === 'qr') buscarQrCode(); }, 15000);
    // Respaldo: alem de esperar o webhook avisar via Realtime, tambem CONSULTA o status
    // direto na Evolution API a cada 5s. Cobre o caso do webhook nao avisar por algum
    // motivo (evento com nome diferente do esperado, falha ao gravar, etc) - sem isso, o
    // WhatsApp podia ficar conectado de verdade e a tela continuar presa mostrando QR Code
    const statusPollRef = setInterval(handleVerificarStatusAgora, 5000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); clearInterval(statusPollRef); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canalSelecionado, whatsappConectado, whatsappStatus]);

  const estadoAoAbrirRef = useRef<boolean | null>(null);
  useEffect(() => {
    // Modal acabou de abrir pro WhatsApp — guarda o estado de conexao "de largada"
    // (so depois que o estado real foi verificado; `null` ainda nao e desconectado).
    if (canalSelecionado?.id === 'whatsapp' && whatsappStatus !== null && estadoAoAbrirRef.current === null) {
      estadoAoAbrirRef.current = whatsappConectado;
    }
    if (!canalSelecionado) estadoAoAbrirRef.current = null; // modal fechou, reseta pra proxima vez que abrir
  }, [canalSelecionado, whatsappConectado, whatsappStatus]);

  useEffect(() => {
    if (canalSelecionado?.id !== 'whatsapp') return;
    // So fecha sozinho se estava DESCONECTADO no momento em que o modal abriu, e agora
    // ficou conectado (ou seja, conectou de verdade AGORA, tipicamente por escanear o QR).
    // Se o modal ja abriu conectado (reaberto depois, ou pagina atualizada ja conectado),
    // NAO fecha sozinho — senao os botoes de "Importar conversas antigas" e "Desconectar
    // numero" ficariam quase inacessiveis
    if (whatsappConectado && estadoAoAbrirRef.current === false) {
      if (pollRef.current) clearInterval(pollRef.current);
      setTimeout(() => setCanalSelecionado(null), 1200); // deixa ver o "Conectado!" antes de fechar
    }
  }, [whatsappConectado, canalSelecionado]);

  // Apenas Administradores têm acesso a Integrações (Conexões, Mensagens Rápidas, Robozinho e Figurinhas)
  const isAdmin = Boolean(user?.isAdmin || (user?.role as any) === 'admin' || (user?.role as any) === 'master');
  if (!isAdmin) {
    return (
      <div className="p-8 text-center bg-slate-900/60 rounded-3xl border border-white/10 max-w-md mx-auto my-12 space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto">
          <Plug size={22} />
        </div>
        <h3 className="text-base font-black text-white">Acesso Restrito</h3>
        <p className="text-xs text-white/50 leading-relaxed">
          Esta área de configurações de integrações e mensagens pré-definidas é exclusiva para administradores da empresa.
        </p>
      </div>
    );
  }

  const TODAS_TABS: { id: IntegracoesTab; label: string; icon: any }[] = [
    { id: 'conexoes', label: 'Conexões', icon: Plug },
    { id: 'mensagens_rapidas', label: 'Mensagens Rápidas', icon: Zap },
    { id: 'agendamento', label: 'Agendamento', icon: CalendarClock },
    { id: 'robozinho_rafa', label: 'Robozinho Rafa', icon: Bot },
    { id: 'bots', label: 'Bots', icon: Workflow },
    { id: 'figurinhas', label: 'Figurinhas WhatsApp', icon: Smile },
  ];
  const TABS = TODAS_TABS;
  const tabAtual: IntegracoesTab = tab;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl md:text-2xl font-black text-white flex items-center gap-2">
          <Plug size={22} className="text-primary-500" /> Integrações
        </h1>
        <p className="text-xs text-white/40 mt-1">Conecte canais de atendimento, configure mensagens rápidas, agendamentos, Robozinho Rafa e figurinhas do WhatsApp.</p>
      </div>

      {/* Abas */}
      {isAdmin && <div className="flex gap-2 overflow-x-auto custom-scrollbar pb-1">
        {TABS.map(t => (
          <button
            key={t.id}
            onClick={() => handleTabChange(t.id)}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest whitespace-nowrap transition-all shrink-0 cursor-pointer",
              tabAtual === t.id ? "bg-primary-500 text-slate-950 shadow-lg" : "bg-white/5 text-white/40 hover:text-white"
            )}
          >
            <t.icon size={14} />
            {t.label}
          </button>
        ))}
      </div>}

      {tabAtual === 'conexoes' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {CANAIS.map(canal => {
            const isGoogle = canal.id === 'google_contacts';
            const isMeta = canal.id === 'facebook' || canal.id === 'instagram';
            const conectado = isGoogle
              ? !!googleAccount
              : canal.id === 'whatsapp'
                ? whatsappConectado
                : canal.id === 'facebook'
                  ? metaFacebookConectado
                  : canal.id === 'instagram'
                    ? metaInstagramConectado
                    : false;
            const verificando = canal.id === 'whatsapp'
              ? whatsappStatus === null && !whatsappVerificacaoFalhou
              : isMeta && metaEstado === 'verificando';
            const verificacaoFalhou = canal.id === 'whatsapp'
              ? whatsappStatus === null && whatsappVerificacaoFalhou
              : isMeta && metaEstado === 'indefinido';
            const badgeText = verificacaoFalhou
              ? 'Não verificado'
              : verificando
                ? 'Verificando…'
                : conectado ? 'Conectado' : 'Não conectado';
            const badgeClassName = conectado
              ? "border-emerald-500/30 text-emerald-400"
              : verificacaoFalhou ? "border-amber-500/30 text-amber-400" : "";
            const buttonText = isGoogle
              ? (googleAccount ? 'Sincronizar / Gerenciar' : 'Conectar')
              : (conectado || verificando || verificacaoFalhou ? 'Ver Conexão' : 'Conectar');

            const freqLabel = googleSyncConfig.frequency === 'daily'
              ? 'Por Dia'
              : googleSyncConfig.frequency === 'weekly'
              ? 'Por Semana'
              : googleSyncConfig.frequency === 'monthly'
              ? 'Por Mês'
              : 'Manual';

            return (
              <GlassCard key={canal.id} className="p-5 space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center gap-3">
                    <div className={cn("w-11 h-11 rounded-2xl flex items-center justify-center border shrink-0", canal.cor)}>
                      <canal.icon className="w-5 h-5 shrink-0" size={20} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-white truncate">{canal.nome}</p>
                      <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                        <Badge variant="outline" className={badgeClassName}>
                          {badgeText}
                        </Badge>
                        {isGoogle && googleAccount && (
                          <span className="text-[10px] text-white/40 truncate max-w-[130px]" title={googleAccount.email}>
                            {googleAccount.email}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <p className="text-[11px] text-white/40 leading-relaxed">{canal.descricao}</p>

                  {isGoogle && googleAccount && (
                    <div className="p-2.5 rounded-xl bg-white/5 border border-white/5 space-y-1 text-[10px]">
                      <div className="flex items-center justify-between text-white/70">
                        <span className="flex items-center gap-1 font-medium">
                          <Clock size={11} className="text-primary-400" /> Sincronização:
                        </span>
                        <span className="font-bold text-primary-300">{freqLabel}</span>
                      </div>
                      {googleAccount.lastSyncAt && (
                        <p className="text-white/40 truncate">
                          Última: {new Date(googleAccount.lastSyncAt).toLocaleString('pt-BR')}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {isGoogle && googleAccount ? (
                  <div className="space-y-2 pt-1">
                    <button
                      onClick={handleSalvarNoGoogleDireto}
                      disabled={salvandoGoogleDireto}
                      className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-black uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 shadow-md shadow-emerald-500/20 cursor-pointer disabled:opacity-50"
                    >
                      <Upload size={13} className={salvandoGoogleDireto ? "animate-bounce" : ""} />
                      <span>{salvandoGoogleDireto ? "Salvando no Google..." : "Salvar Contatos no Google"}</span>
                    </button>

                    <button
                      onClick={() => setIsGoogleSyncModalOpen(true)}
                      className="w-full py-2 rounded-xl bg-white/5 hover:bg-white/10 text-white/80 hover:text-white text-[10px] font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-1.5 cursor-pointer border border-white/5"
                    >
                      <RefreshCw size={11} />
                      <span>Abrir Central de Sincronização</span>
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => {
                      if (isGoogle) {
                        setIsGoogleSyncModalOpen(true);
                      } else {
                        setCanalSelecionado(canal);
                      }
                    }}
                    className="w-full py-2.5 rounded-xl bg-white/5 hover:bg-primary-500 hover:text-slate-950 text-white/70 text-[11px] font-black uppercase tracking-widest transition-all cursor-pointer"
                  >
                    {buttonText}
                  </button>
                )}
              </GlassCard>
            );
          })}
          <DiscoServidorCard />
        </div>
      )}

      {tabAtual === 'agendamento' && (
        <div className="space-y-4">
          <div>
            <h3 className="text-lg font-bold text-white tracking-tight italic uppercase">Agenda de status e mensagens</h3>
            <p className="text-xs text-white/50">Tudo o que está agendado. Toque num horário para agendar um status ou uma mensagem.</p>
          </div>
          <AgendaCentral
            userId={user?.id}
            userName={user?.name}
            onAbrirConversa={(telefone, nome) => window.dispatchEvent(new CustomEvent('crm-abrir-conversa', { detail: { telefone, nome } }))}
          />
        </div>
      )}

      {tabAtual === 'mensagens_rapidas' && (
        <QuickRepliesManager isAdmin={isAdmin} />
      )}

      {tabAtual === 'robozinho_rafa' && (
        <RobozinhoRafaModule currentCompany={currentCompany} user={user} />
      )}

      {tabAtual === 'bots' && (
        <BotsModule onAbrirAgente={() => handleTabChange('robozinho_rafa')} />
      )}

      {tabAtual === 'figurinhas' && (
        <FigurinhasManager user={user} currentCompany={currentCompany} />
      )}

      <Modal isOpen={!!canalSelecionado} onClose={() => setCanalSelecionado(null)} title={canalSelecionado ? `Conectar ${canalSelecionado.nome}` : ''} size="sm" className="max-w-sm">
        {canalSelecionado && (canalSelecionado.id === 'facebook' || canalSelecionado.id === 'instagram') && (
          <MetaConexaoPanel userId={user?.id} />
        )}
        {canalSelecionado && canalSelecionado.implementado && canalSelecionado.id === 'whatsapp' && (
          <div className="space-y-3 text-center py-1">
            {whatsappStatus === null ? (
              <div className="py-10">
                <RefreshCw size={24} className="animate-spin text-primary-400 mx-auto" />
                <p className="text-xs text-white/40 mt-3">
                  {whatsappVerificacaoFalhou ? 'Não foi possível verificar a conexão do WhatsApp.' : 'Consultando a conexão…'}
                </p>
                {whatsappVerificacaoFalhou && (
                  <button
                    onClick={handleVerificarStatusAgora}
                    disabled={verificandoStatus}
                    className="text-[11px] font-black uppercase tracking-widest text-primary-400 hover:text-primary-300 mt-3 disabled:opacity-50"
                  >
                    {verificandoStatus ? 'Verificando…' : 'Tentar de novo'}
                  </button>
                )}
              </div>
            ) : whatsappConectado ? (
              <>
                <div className="w-16 h-16 rounded-2xl flex items-center justify-center border border-emerald-500/20 bg-emerald-500/10 mx-auto">
                  <CheckCircle2 size={28} className="text-emerald-400" />
                </div>
                <p className="text-sm font-bold text-white">WhatsApp conectado!</p>
                <p className="text-xs text-white/40">As mensagens já estão chegando direto no Funil de Atendimento.</p>

                {importando && progressoImport ? (
                  <div className="space-y-2 pt-2">
                    <div className="w-full h-2 bg-white/5 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-primary-500 transition-all"
                        style={{ width: `${progressoImport.total ? Math.round((progressoImport.atual / progressoImport.total) * 100) : 0}%` }}
                      />
                    </div>
                    <p className="text-[10px] text-white/40">
                      Importando conversa {progressoImport.atual} de {progressoImport.total}
                      {progressoImport.ultimoChat ? ` — ${progressoImport.ultimoChat}` : ''}
                    </p>
                  </div>
                ) : (
                  <button
                    onClick={handleImportarHistorico}
                    className="text-[11px] font-black uppercase tracking-widest text-primary-400 hover:text-primary-300 mx-auto block pt-2"
                  >
                    Importar conversas antigas
                  </button>
                )}

                <button
                  onClick={handleReiniciarConexao}
                  disabled={reiniciando || desconectando}
                  className="text-[11px] font-black uppercase tracking-widest text-white/50 hover:text-white disabled:opacity-50 mx-auto block pt-2"
                >
                  {reiniciando ? 'Reiniciando...' : 'Reiniciar conexão'}
                </button>

                <button
                  onClick={handleDesconectar}
                  disabled={desconectando}
                  className="text-[11px] font-black uppercase tracking-widest text-rose-400 hover:text-rose-300 disabled:opacity-50 mx-auto block pt-2"
                >
                  {desconectando ? 'Desconectando...' : 'Desconectar número'}
                </button>
                {qrError && (
                  <p className="text-xs text-rose-400 leading-relaxed max-w-xs mx-auto pt-1">{qrError}</p>
                )}
                {reiniciarError && (
                  <p className="text-xs text-rose-400 leading-relaxed max-w-xs mx-auto pt-1">{reiniciarError}</p>
                )}
              </>
            ) : (
              <>
                {/* Alternancia QR x codigo por numero — os dois caminhos conectam o mesmo numero;
                    o codigo ajuda quando o QR nao pega (antes era preciso ir no manager da Evolution) */}
                <div className="flex items-center justify-center gap-1 p-1 rounded-xl bg-white/5 w-fit mx-auto">
                  <button
                    onClick={() => trocarModoConexao('qr')}
                    className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wide transition-colors", modoConexao === 'qr' ? "bg-primary-500 text-white" : "text-white/50 hover:text-white")}
                  >
                    <QrCode size={12} /> QR Code
                  </button>
                  <button
                    onClick={() => trocarModoConexao('codigo')}
                    className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wide transition-colors", modoConexao === 'codigo' ? "bg-primary-500 text-white" : "text-white/50 hover:text-white")}
                  >
                    <Hash size={12} /> Código por número
                  </button>
                </div>
                {modoConexao === 'codigo' ? (
              <>
                <div className="space-y-0.5">
                  <p className="text-sm font-bold text-white">Conectar pelo número de telefone</p>
                  <p className="text-xs text-white/40 leading-relaxed max-w-[280px] mx-auto">
                    Informe o número que vai conectar e digite o código gerado no WhatsApp desse celular — sem precisar escanear QR.
                  </p>
                </div>
                <input
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  value={numeroTelefone}
                  onChange={(e) => setNumeroTelefone(formatarNumeroTelefone(e.target.value))}
                  placeholder="Ex.: +55 (11) 99999-9999"
                  className="w-full max-w-[280px] mx-auto block bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-white text-center text-sm tracking-wider placeholder:text-white/25 focus:outline-none focus:border-primary-400/60"
                />
                {pairingCode && (
                  <>
                    <div className="py-1">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-white/40 mb-1">Seu código de conexão</p>
                      <p className="text-4xl font-black font-mono tracking-[0.25em] text-white">{formatarPairingCode(pairingCode)}</p>
                    </div>
                    <ol className="text-left text-xs text-white/50 leading-relaxed max-w-[290px] mx-auto space-y-1 list-decimal list-inside">
                      <li>No celular desse número, abra o WhatsApp</li>
                      <li>Toque em <span className="text-white/80 font-semibold">Aparelhos conectados</span> → <span className="text-white/80 font-semibold">Conectar aparelho</span></li>
                      <li>Toque em <span className="text-white/80 font-semibold">Conectar com número de telefone</span></li>
                      <li>Digite o código acima</li>
                    </ol>
                    <p className="text-[11px] text-amber-400/90 leading-relaxed max-w-[280px] mx-auto">O código vale por poucos minutos. Se expirar, gere outro aqui embaixo.</p>
                  </>
                )}
                {codigoError && (
                  <p className="text-xs text-rose-400 leading-relaxed max-w-xs mx-auto">{codigoError}</p>
                )}
                <div className="pt-1">
                  <button
                    onClick={buscarCodigoPareamento}
                    disabled={loadingCodigo}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-primary-500 hover:bg-primary-400 text-white text-[11px] font-bold uppercase tracking-widest transition-colors disabled:opacity-50"
                  >
                    {loadingCodigo ? <><RefreshCw size={12} className="animate-spin" /> Gerando...</> : pairingCode ? <><RefreshCw size={12} /> Gerar outro código</> : 'Gerar código'}
                  </button>
                </div>
                <p className="text-[11px] text-white/30 leading-relaxed max-w-[280px] mx-auto">Assim que o código for aceito no celular, esta tela reconhece a conexão sozinha.</p>
              </>
                ) : qrError ? (
              <>
                <p className="text-sm font-bold text-rose-400">Não foi possível gerar o QR Code</p>
                <p className="text-xs text-white/40 leading-relaxed max-w-xs mx-auto">{qrError}</p>
                <button onClick={buscarQrCode} className="text-[11px] font-black uppercase tracking-widest text-primary-400 hover:text-primary-300 flex items-center gap-1.5 mx-auto">
                  <RefreshCw size={12} /> Tentar de novo
                </button>
              </>
            ) : loadingQr && !qrCode ? (
              <div className="py-10">
                <RefreshCw size={24} className="animate-spin text-primary-400 mx-auto" />
                <p className="text-xs text-white/40 mt-3">Gerando QR Code...</p>
              </div>
            ) : (
              <>
                {qrCode && (
                  <div className="w-64 h-64 mx-auto bg-white rounded-xl p-3 shadow-lg shadow-black/20">
                    <img src={qrCode} alt="QR Code do WhatsApp" className="w-full h-full grayscale contrast-125" />
                  </div>
                )}
                <div className="space-y-0.5">
                  <p className="text-sm font-bold text-white">Escaneie com o WhatsApp</p>
                  <p className="text-xs text-white/40 leading-relaxed max-w-[260px] mx-auto">
                    Abra o WhatsApp no celular → Configurações → Aparelhos Conectados → Conectar um Aparelho
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    onClick={buscarQrCode}
                    disabled={loadingQr}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white text-[10px] font-bold uppercase tracking-wide transition-colors disabled:opacity-40"
                  >
                    <RefreshCw size={12} className={loadingQr ? 'animate-spin' : ''} /> Gerar novo QR
                  </button>
                  <button
                    onClick={handleVerificarStatusAgora}
                    disabled={verificandoStatus}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-[10px] font-bold uppercase tracking-wide transition-colors disabled:opacity-40"
                  >
                    <CheckCircle2 size={12} className={verificandoStatus ? 'animate-pulse' : ''} /> Já escaneei
                  </button>
                </div>
              </>
            )}
              <div className="pt-1">
                <button
                  onClick={handleReiniciarConexao}
                  disabled={reiniciando}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white text-[10px] font-bold uppercase tracking-wide transition-colors disabled:opacity-40 mx-auto"
                >
                  <RefreshCw size={12} className={reiniciando ? 'animate-spin' : ''} /> {reiniciando ? 'Reiniciando...' : 'Reiniciar conexão'}
                </button>
                {reiniciarError && (
                  <p className="text-xs text-rose-400 leading-relaxed max-w-xs mx-auto pt-2">{reiniciarError}</p>
                )}
              </div>
              </>
            )}
          </div>
        )}
        {canalSelecionado && !canalSelecionado.implementado && (
          <div className="space-y-4 text-center py-2">
            <div className={cn("w-16 h-16 rounded-2xl flex items-center justify-center border mx-auto", canalSelecionado.cor)}>
              <QrCode size={28} />
            </div>
            <p className="text-sm font-bold text-white">Integração em breve</p>
            <p className="text-xs text-white/40 leading-relaxed max-w-xs mx-auto">
              A conexão direta com {canalSelecionado.nome} ainda está sendo preparada. Assim que estiver disponível, você vai poder conectar por aqui (QR Code ou login da conta).
            </p>
          </div>
        )}
      </Modal>

      {/* Modal de Sincronização e Conexão com Google Contatos */}
      <GoogleContactsSyncModal
        isOpen={isGoogleSyncModalOpen}
        onClose={() => {
          setIsGoogleSyncModalOpen(false);
          setGoogleAccount(getSavedGoogleAccount());
        }}
        companyId={currentCompany?.id}
      />
    </div>
  );
};
