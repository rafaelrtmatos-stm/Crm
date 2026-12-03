import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../supabase';
import { Company, AppUser, Lead } from '../types';
import { cn, AvatarPhoto, Badge, ChannelLogoBadge } from './SharedUI';
import { leadLastMessageDate, formatListTime } from '../lib/leadTime';
import {
  X, Search, Send, Forward, Check, Loader2, FileText, Image as ImageIcon, Music, Mic
} from 'lucide-react';

interface ForwardMessageModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Uma mensagem ou várias (modo "Selecionar mensagens"). */
  messageToForward: any | any[];
  currentCompany: Company | null;
  user: AppUser | null;
  onForwardSuccess?: (targetLead: Lead, totalMensagens?: number) => void;
}

export const ForwardMessageModal: React.FC<ForwardMessageModalProps> = ({
  isOpen,
  onClose,
  messageToForward,
  currentCompany,
  user,
  onForwardSuccess,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [sendingToPhone, setSendingToPhone] = useState<string | null>(null);
  const [sentSuccessPhone, setSentSuccessPhone] = useState<string | null>(null);
  const [progresso, setProgresso] = useState<{ atual: number; total: number } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSearchTerm('');
    setSendingToPhone(null);
    setSentSuccessPhone(null);
    setProgresso(null);

    const carregarContatos = async () => {
      setLoadingLeads(true);
      try {
        const { data, error } = await supabase
          .from('leads')
          .select('id, company_id, full_name, contact_name, whatsapp_name, phone, source_type, photo_url, status, last_message_text, last_client_message_text, last_client_message_at, last_message_at, updated_at')
          .eq('company_id', 'rafa-arts')
          .not('phone', 'is', null)
          .order('last_message_at', { ascending: false, nullsFirst: false })
          .limit(200);

        if (!error && data) {
          // Deduplica por telefone
          const vistos = new Set<string>();
          const unicos: any[] = [];
          for (const item of data) {
            const num = (item.phone || '').replace(/\D/g, '');
            if (!num || vistos.has(num)) continue;
            vistos.add(num);
            unicos.push(item);
          }
          setLeads(unicos);
        }
      } catch (err) {
        console.error('Erro ao carregar contatos para encaminhar:', err);
      } finally {
        setLoadingLeads(false);
      }
    };

    carregarContatos();
  }, [isOpen]);

  const mensagens: any[] = (Array.isArray(messageToForward) ? messageToForward : [messageToForward]).filter(Boolean);
  if (!isOpen || mensagens.length === 0) return null;
  const varias = mensagens.length > 1;

  const getNomeContato = (l: any) =>
    (l.contact_name || l.full_name || l.whatsapp_name || l.phone || 'Cliente').trim();

  const contatosFiltrados = leads.filter(l => {
    if (!searchTerm.trim()) return true;
    const s = searchTerm.toLowerCase();
    const nome = getNomeContato(l).toLowerCase();
    const tel = (l.phone || '').replace(/\D/g, '');
    return nome.includes(s) || tel.includes(s);
  });

  const montarPayload = (msg: any) => {
    const mediaContentType = msg.mediaContentType || msg.contentType;
    const ehSticker = mediaContentType === 'sticker' || msg.isSticker;
    const ehAudio = mediaContentType === 'audio' || msg.isAudio;
    const ehImage = mediaContentType === 'image' || msg.isImage;
    const ehVideo = mediaContentType === 'video' || msg.isVideo;
    const ehDoc = mediaContentType === 'document' || msg.isDocument;

    let mediaType: string | undefined = undefined;
    if (ehSticker) mediaType = 'sticker';
    else if (ehImage) mediaType = 'image';
    else if (ehAudio) mediaType = 'audio';
    else if (ehVideo) mediaType = 'video';
    else if (ehDoc) mediaType = 'document';

    return {
      text: msg.text || msg.transcription?.text || '',
      mediaUrl: msg.mediaUrl,
      mediaType,
      fileName: msg.fileName,
    };
  };

  const handleSendForward = async (leadAlvo: any) => {
    if (sendingToPhone) return;
    const phone = leadAlvo.phone;
    if (!phone) return;

    setSendingToPhone(phone);
    try {
      const senderRole = user?.isAdmin ? 'Adm' : 'Atendente';
      const senderDisplay = user?.name ? `${user.name} (${senderRole})` : senderRole;

      // Envia na ordem em que aparecem na conversa, uma de cada vez (o WhatsApp mantém a ordem).
      for (let i = 0; i < mensagens.length; i++) {
        setProgresso({ atual: i + 1, total: mensagens.length });
        const { text, mediaUrl, mediaType, fileName } = montarPayload(mensagens[i]);

        const resp = await fetch('/api/whatsapp-send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': user?.id || '' },
          body: JSON.stringify({
            phone,
            text: text || undefined,
            mediaUrl: mediaUrl || undefined,
            mediaType,
            fileName: fileName || undefined,
            senderName: senderDisplay,
            leadId: leadAlvo.id || null,
          }),
        });

        const respJson = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(
            (respJson.error || 'Falha ao enviar mensagem') +
            (varias ? ` (enviadas ${i} de ${mensagens.length})` : '')
          );
        }
        if (i < mensagens.length - 1) await new Promise(r => setTimeout(r, 500));
      }

      setSentSuccessPhone(phone);
      if (onForwardSuccess) {
        onForwardSuccess(leadAlvo, mensagens.length);
      }
      setTimeout(() => {
        onClose();
      }, 1200);
    } catch (err: any) {
      console.error('Erro ao encaminhar mensagem:', err);
      alert(`Não foi possível encaminhar: ${err.message || 'Erro de conexão'}`);
    } finally {
      setSendingToPhone(null);
      setProgresso(null);
    }
  };

  const previewUltima = (l: any): React.ReactNode => {
    const txt = (l.last_message_text || l.last_client_message_text || '').trim();
    const low = txt.toLowerCase();
    if (/\.(m4a|mp3|ogg|opus|wav)$/i.test(txt) || low.includes('áudio') || low.includes('audio') || low.includes('voz')) {
      return (
        <span className="inline-flex items-center gap-1 truncate text-white/70">
          <Mic size={13} className="text-[#53bdeb] shrink-0" />
          <span className="truncate">{txt && !/\.(m4a|mp3|ogg|opus|wav)$/i.test(txt) ? txt.replace(/^[🎤🎵]\s*/, '') : 'Áudio'}</span>
        </span>
      );
    }
    if (/\.(jpg|jpeg|png|webp|gif)$/i.test(txt) || low.includes('foto') || low.includes('imagem')) {
      return (
        <span className="inline-flex items-center gap-1 truncate text-white/70">
          <ImageIcon size={13} className="text-emerald-400 shrink-0" />
          <span className="truncate">{txt && !/\.(jpg|jpeg|png|webp|gif)$/i.test(txt) ? txt : 'Foto'}</span>
        </span>
      );
    }
    return <span className="truncate">{txt || 'Sem mensagens'}</span>;
  };

  const primeira = mensagens[0];
  const resumoPrimeira =
    primeira.text || primeira.transcription?.text || primeira.fileName || (primeira.mediaUrl ? 'Arquivo de mídia' : 'Mensagem');

  return createPortal(
    <div
      className="fixed inset-0 z-[350] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-white/10 rounded-3xl shadow-2xl w-full max-w-md max-h-[85vh] flex flex-col overflow-hidden text-white"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho + filtro (mesmo estilo da aba Conversas) */}
        <div className="p-6 border-b border-white/10 space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="text-xl font-bold text-white flex items-center gap-2">
              <Forward size={18} className="text-sky-400" />
              Encaminhar {varias ? `${mensagens.length} mensagens` : 'mensagem'}
            </h3>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-xl hover:bg-white/10 text-white/50 hover:text-white flex items-center justify-center transition-colors"
            >
              <X size={18} />
            </button>
          </div>

          <div className="relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
            <input
              type="text"
              autoFocus
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrar chats..."
              className="w-full bg-white/5 border border-white/10 rounded-xl py-2 pl-9 pr-3 text-xs text-white placeholder:text-white/40 outline-none focus:border-sky-400 transition-colors"
            />
          </div>
        </div>

        {/* Prévia do que será enviado */}
        <div className="px-4 py-2.5 bg-black/40 border-b border-white/10 flex items-center gap-3">
          <div className="text-[10px] font-black uppercase tracking-wider text-sky-400 shrink-0">
            {varias ? 'Mensagens:' : 'Mensagem:'}
          </div>
          <div className="flex-1 min-w-0 flex items-center gap-2">
            {!varias && primeira.mediaUrl && (
              primeira.mediaContentType === 'image' || primeira.isImage ? (
                <img src={primeira.mediaUrl} alt="" className="w-7 h-7 rounded-lg object-cover shrink-0 border border-white/10" />
              ) : primeira.mediaContentType === 'sticker' || primeira.isSticker ? (
                <img src={primeira.mediaUrl} alt="" className="w-7 h-7 object-contain shrink-0" />
              ) : primeira.mediaContentType === 'audio' || primeira.isAudio ? (
                <Music size={14} className="text-emerald-400 shrink-0" />
              ) : (
                <FileText size={14} className="text-primary-400 shrink-0" />
              )
            )}
            <p className="text-xs text-white/80 truncate">
              {varias ? `${mensagens.length} mensagens selecionadas (enviadas na ordem da conversa)` : resumoPrimeira}
            </p>
          </div>
        </div>

        {/* Lista de contatos: mesmo layout das linhas da aba Conversas */}
        <div className="flex-1 overflow-y-auto custom-scrollbar">
          {loadingLeads ? (
            <div className="flex flex-col items-center justify-center py-12 gap-2 text-white/40">
              <Loader2 size={24} className="animate-spin text-sky-400" />
              <span className="text-xs font-medium">Carregando contatos...</span>
            </div>
          ) : contatosFiltrados.length === 0 ? (
            <div className="text-center py-10 text-white/40 text-xs">
              Nenhum contato encontrado com essa busca.
            </div>
          ) : (
            contatosFiltrados.map((lead: any) => {
              const nome = getNomeContato(lead);
              const isSendingThis = sendingToPhone === lead.phone;
              const isSentSuccess = sentSuccessPhone === lead.phone;
              const timeStr = formatListTime(leadLastMessageDate({
                lastMessageAt: lead.last_message_at,
                lastClientMessageAt: lead.last_client_message_at,
                updatedAt: lead.updated_at,
              }));

              return (
                <div
                  key={lead.id}
                  className="p-3 border-b border-white/5 transition-all group relative hover:bg-white/5"
                >
                  <div className="flex items-start gap-2.5">
                    <AvatarPhoto photoUrl={lead.photo_url} name={nome} className="w-9 h-9 bg-slate-800 border-white/10 shrink-0 mt-0.5" textClassName="text-[11px] text-white/40" />
                    <div className="flex-1 min-w-0">
                      <div className="flex justify-between items-start mb-1 gap-2">
                        <p className="font-bold transition-colors truncate text-sm text-white group-hover:text-primary-300">{nome}</p>
                        <span className="text-[10px] font-black text-white/30 uppercase shrink-0">{timeStr}</span>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-white/50 truncate min-w-0">
                        {previewUltima(lead)}
                      </div>

                      <div className="mt-1.5 flex items-center gap-2">
                        {lead.status && (
                          <Badge variant="primary" className="px-2 py-0 h-5 text-[9px] uppercase font-black">
                            {lead.status}
                          </Badge>
                        )}
                        <div className="ml-auto flex items-center gap-2">
                          <ChannelLogoBadge channel={lead.source_type} className="w-3.5 h-3.5" />
                          <button
                            type="button"
                            disabled={!!sendingToPhone || isSentSuccess}
                            onClick={() => handleSendForward(lead)}
                            className={cn(
                              "px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 transition-all cursor-pointer shadow-sm active:scale-95 disabled:cursor-default",
                              isSentSuccess
                                ? "bg-emerald-500 text-slate-950 font-black"
                                : "bg-sky-500 hover:bg-sky-400 text-slate-950 font-black disabled:opacity-50"
                            )}
                          >
                            {isSendingThis ? (
                              <>
                                <Loader2 size={13} className="animate-spin" />
                                <span>{progresso && varias ? `Enviando ${progresso.atual}/${progresso.total}` : 'Enviando...'}</span>
                              </>
                            ) : isSentSuccess ? (
                              <>
                                <Check size={13} strokeWidth={3} />
                                <span>Enviado!</span>
                              </>
                            ) : (
                              <>
                                <Send size={12} />
                                <span>Enviar</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
