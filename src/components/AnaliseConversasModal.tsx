// BOTÃO "ANÁLISE" DE CONVERSAS (Conversas): painel com quem está SEM RESPOSTA, ordenado por
// maior tempo de espera — é a varredura que antes era feita à mão fora do sistema.
//
// De onde vem a lista (consulta LEVE, sem varrer crm_messages):
// - Os leads já carregados na tela de Conversas trazem `waiting_since` (preenchido quando a
//   última palavra foi do cliente e limpo quando a empresa responde ou a conversa é resolvida),
//   `last_client_message_text/at` e a etapa. Quem chama (MessagesModule) já filtra por
//   waitingSince + permissão de etapa (permissoesEtapa.ts) e passa só esses leads pra cá.
// - Pra saber se a última mensagem do cliente foi ÁUDIO (e pegar a transcrição), aí sim há
//   UMA consulta limitada em crm_messages: só os lead_ids da lista de espera (poucos),
//   direction='incoming', ordenada por created_at desc, com teto de linhas.
// - Transcrição que já existir na fila do WhatsApp (wa_transcricao_fila) também é aproveitada.
//
// Transcrever na hora: reaproveita o caminho que já existe (lib/audioTranscription.ts ->
// POST /api/transcrever-audio, Groq/Whisper no servidor) e salva do MESMO jeito que o chat
// salva (crm_messages.transcription/... + espelho em wa_transcricao_fila), pra conversa abrir
// já com o texto e ninguém precisar transcrever de novo.
import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Clock, Loader2, Mic, X } from 'lucide-react';
import { Modal, cn } from './SharedUI';
import { supabase } from '../supabase';
import { showAlert } from '../lib/notify';
import { transcribeAudioMessage } from '../lib/audioTranscription';
import type { AppUser, Lead } from '../types';

type UltimaMensagem = {
  id: string;
  leadId: string;
  phone?: string;
  text?: string;
  ehAudio: boolean;
  mediaUrl?: string;
  whatsappMessageId?: string;
  transcricao?: string;
  transcriptionStatus?: string;
  createdAt?: string;
};

// Mesma normalização do chat (Modules.tsx): URL de mídia guardada com o endereço de um
// deploy antigo da Vercel vira só o caminho relativo, que é o que o servidor entende.
const normalizarMediaUrl = (url?: string | null): string | undefined => {
  if (!url) return undefined;
  const m = /^https?:\/\/[^/?#]+(\/api\/whatsapp-media\?[^#]*)$/i.exec(url.trim());
  return m ? m[1] : url;
};

const msData = (v: any): number => {
  if (!v) return 0;
  if (typeof v?.toDate === 'function') { try { return v.toDate().getTime(); } catch { return 0; } }
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
};

// Mesmo formato do tempo de espera usado no chat ("45s", "14 min", "2h 15m", "1d 4h").
const formatarEspera = (desde: any, agora: number): string => {
  const ini = msData(desde);
  if (!ini) return '';
  const diffSec = Math.max(0, Math.floor((agora - ini) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  const remMin = diffMin % 60;
  if (diffHours < 24) return remMin > 0 ? `${diffHours}h ${remMin}m` : `${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  const remHours = diffHours % 24;
  return remHours > 0 ? `${diffDays}d ${remHours}h` : `${diffDays}d`;
};

export const AnaliseConversasModal = ({
  aberto,
  onFechar,
  leads,
  user,
  getNome,
  onAbrirConversa,
}: {
  aberto: boolean;
  onFechar: () => void;
  leads: Lead[];
  user: AppUser | null;
  getNome: (l: Lead) => string;
  onAbrirConversa: (l: Lead) => void;
}) => {
  const [carregando, setCarregando] = useState(false);
  const [mensagens, setMensagens] = useState<Map<string, UltimaMensagem>>(new Map());
  const [etapas, setEtapas] = useState<Map<string, string>>(new Map());
  const [transcricoes, setTranscricoes] = useState<Map<string, string>>(new Map());
  const [transcrevendo, setTranscrevendo] = useState<Set<string>>(new Set());
  const [agora, setAgora] = useState(() => Date.now());

  // Quem espera há mais tempo primeiro.
  const ordenados = useMemo(
    () => [...leads].sort((a, b) => (msData(a.waitingSince) || Infinity) - (msData(b.waitingSince) || Infinity)),
    [leads],
  );

  // Relógio discreto: os tempos de espera sobem enquanto o painel está aberto.
  useEffect(() => {
    if (!aberto) return;
    const t = setInterval(() => setAgora(Date.now()), 30000);
    return () => clearInterval(t);
  }, [aberto]);

  useEffect(() => {
    if (!aberto) return;
    let ativo = true;
    setCarregando(true);
    setMensagens(new Map());
    setTranscricoes(new Map());
    (async () => {
      try {
        // Nomes das etapas (tabela pequena, uma consulta só).
        const { data: stages } = await supabase.from('funnel_stages').select('id, name');
        if (ativo && stages) {
          setEtapas(new Map((stages as any[]).map(s => [s.id, s.name || ''])));
        }
        const ids = ordenados.map(l => l.id).filter(Boolean);
        if (!ids.length) return;
        // Última mensagem RECEBIDA de cada lead da lista — consulta limitada aos poucos
        // leads que estão esperando (nunca a tabela inteira).
        const limite = Math.min(ids.length * 3, 300);
        const { data: rows, error } = await supabase
          .from('crm_messages')
          .select('id, lead_id, phone, text, content_type, media_url, transcription, transcription_status, whatsapp_message_id, is_note, deleted_at, created_at')
          .eq('company_id', 'rafa-arts')
          .eq('direction', 'incoming')
          .in('lead_id', ids)
          .order('created_at', { ascending: false })
          .limit(limite);
        if (error) throw error;
        const porLead = new Map<string, UltimaMensagem>();
        for (const r of (rows || []) as any[]) {
          if (!r.lead_id || porLead.has(r.lead_id) || r.is_note || r.deleted_at) continue;
          porLead.set(r.lead_id, {
            id: r.id,
            leadId: r.lead_id,
            phone: r.phone || undefined,
            text: r.text || undefined,
            ehAudio: r.content_type === 'audio',
            mediaUrl: normalizarMediaUrl(r.media_url),
            whatsappMessageId: r.whatsapp_message_id || undefined,
            transcricao: r.transcription?.text || undefined,
            transcriptionStatus: r.transcription_status || undefined,
            createdAt: r.created_at,
          });
        }
        if (ativo) setMensagens(porLead);
        // Áudio sem transcrição em crm_messages pode já ter o texto na fila do WhatsApp.
        const semTexto = [...porLead.values()].filter(m => m.ehAudio && !m.transcricao && m.whatsappMessageId);
        if (semTexto.length) {
          const { data: fila } = await supabase
            .from('wa_transcricao_fila')
            .select('whatsapp_message_id, transcription')
            .eq('company_id', 'rafa-arts')
            .in('whatsapp_message_id', semTexto.map(m => m.whatsappMessageId as string));
          if (ativo && fila) {
            const mapa = new Map<string, string>();
            for (const f of fila as any[]) {
              if (f.transcription?.text) mapa.set(f.whatsapp_message_id, f.transcription.text);
            }
            if (mapa.size) {
              setTranscricoes(prev => {
                const novo = new Map(prev);
                for (const m of semTexto) {
                  const t = mapa.get(m.whatsappMessageId as string);
                  if (t) novo.set(m.id, t);
                }
                return novo;
              });
            }
          }
        }
      } catch (e) {
        console.warn('[ANALISE] Falha ao carregar as últimas mensagens:', e);
        // Sem as mensagens, o painel ainda mostra nome/etapa/espera e o texto que o lead já traz.
      } finally {
        if (ativo) setCarregando(false);
      }
    })();
    return () => { ativo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto, leads]);

  const transcrever = async (lead: Lead, msg: UltimaMensagem) => {
    if (!msg.mediaUrl) {
      showAlert('Esse áudio não tem um arquivo associado pra transcrever.');
      return;
    }
    setTranscrevendo(prev => new Set(prev).add(msg.id));
    try {
      const texto = await transcribeAudioMessage(msg.mediaUrl, user?.id);
      // Salva igual ao chat: em crm_messages e, havendo id do WhatsApp, na fila própria —
      // assim a conversa abre já com o texto e não precisa transcrever de novo.
      const campos = {
        transcription: { text: texto, isAutomatic: false, isVisible: true },
        transcription_status: 'completed',
        transcription_error: null,
        transcription_created_at: new Date().toISOString(),
      };
      await supabase.from('crm_messages').update(campos).eq('id', msg.id);
      if (msg.whatsappMessageId) {
        await supabase.from('wa_transcricao_fila').upsert({
          company_id: 'rafa-arts',
          phone: msg.phone || lead.phone,
          whatsapp_message_id: msg.whatsappMessageId,
          media_url: msg.mediaUrl,
          content_type: 'audio',
          ...campos,
        }, { onConflict: 'company_id,whatsapp_message_id' });
      }
      setTranscricoes(prev => new Map(prev).set(msg.id, texto));
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível transcrever esse áudio.');
    } finally {
      setTranscrevendo(prev => { const s = new Set(prev); s.delete(msg.id); return s; });
    }
  };

  return (
    <Modal isOpen={aberto} onClose={onFechar} title="Análise de conversas — sem resposta">
      <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
        <p className="text-xs text-white/50 flex items-start gap-1.5">
          <BarChart3 size={13} className="shrink-0 mt-0.5 text-white/40" />
          Quem mandou a última mensagem e ainda não teve resposta, de quem espera há mais tempo pra quem acabou de mandar. Toque num cliente pra abrir a conversa.
        </p>

        {ordenados.length === 0 ? (
          <p className="text-sm text-white/40 py-6 text-center">Ninguém esperando resposta agora.</p>
        ) : (
          <>
            <p className="text-[11px] font-black uppercase tracking-wider text-rose-400">
              {ordenados.length} {ordenados.length === 1 ? 'cliente aguardando' : 'clientes aguardando'} resposta
            </p>
            {ordenados.map(lead => {
              const msg = mensagens.get(lead.id);
              const espera = formatarEspera(lead.waitingSince, agora);
              const etapaNome = lead.funnelStageId ? etapas.get(lead.funnelStageId) : undefined;
              const transcricao = msg ? (transcricoes.get(msg.id) || msg.transcricao) : undefined;
              const estaTranscrevendo = msg ? transcrevendo.has(msg.id) : false;
              const textoFallback = (lead as any).lastClientMessageText as string | undefined;
              return (
                <div
                  key={lead.id}
                  onClick={() => onAbrirConversa(lead)}
                  className="p-3 rounded-xl bg-white/5 border border-white/10 cursor-pointer hover:bg-white/10 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-bold text-white truncate">{getNome(lead)}</p>
                    {espera && (
                      <span className="shrink-0 flex items-center gap-1 text-[10px] font-black uppercase text-rose-400 bg-rose-500/10 border border-rose-500/20 px-1.5 py-0.5 rounded">
                        <Clock size={10} /> há {espera}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-white/40 mt-0.5">
                    {lead.phone || ''}
                    {etapaNome ? ` · ${etapaNome}` : ''}
                  </p>
                  <div className="mt-2 text-xs text-white/70 leading-relaxed">
                    {carregando && !msg ? (
                      <span className="text-white/30">Carregando a última mensagem…</span>
                    ) : msg?.ehAudio ? (
                      transcricao ? (
                        <span>
                          <span className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-white/40 mb-1">
                            <Mic size={10} /> Transcrição do áudio
                          </span>
                          {transcricao}
                        </span>
                      ) : (
                        <span className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-white/50">
                            <Mic size={12} /> Áudio do cliente
                            {msg.transcriptionStatus === 'processing' && <span className="text-white/30">(transcrição automática em andamento)</span>}
                          </span>
                          <button
                            type="button"
                            disabled={estaTranscrevendo}
                            onClick={(e) => { e.stopPropagation(); void transcrever(lead, msg); }}
                            className={cn(
                              'shrink-0 h-7 px-2.5 rounded-lg border text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50',
                              'bg-primary-500/15 border-primary-500/30 text-primary-300 hover:bg-primary-500/25',
                            )}
                          >
                            {estaTranscrevendo ? <Loader2 size={12} className="animate-spin" /> : <Mic size={12} />}
                            {estaTranscrevendo ? 'Transcrevendo…' : 'Transcrever'}
                          </button>
                        </span>
                      )
                    ) : msg?.text ? (
                      <span>{msg.text.length > 220 ? `${msg.text.slice(0, 220)}…` : msg.text}</span>
                    ) : textoFallback ? (
                      <span>{textoFallback.length > 220 ? `${textoFallback.slice(0, 220)}…` : textoFallback}</span>
                    ) : (
                      <span className="text-white/30">Última mensagem do cliente não localizada.</span>
                    )}
                  </div>
                </div>
              );
            })}
          </>
        )}

        <button
          type="button"
          onClick={onFechar}
          className="w-full h-9 rounded-xl border border-white/10 bg-white/5 text-white/70 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer hover:text-white"
        >
          <X size={13} /> Fechar
        </button>
      </div>
    </Modal>
  );
};
