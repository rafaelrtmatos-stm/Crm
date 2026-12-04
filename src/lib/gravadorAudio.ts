// Gravador de áudio do navegador (microfone) — usado no chat do CRM e no editor de bots.
// Grava em OGG/Opus quando o navegador deixa (Chrome/Android/Firefox); no iPhone (Safari) sai em MP4/AAC.
// O servidor manda pela rota sendWhatsAppAudio da Evolution com `encoding: true`, que converte
// para o formato de nota de voz do WhatsApp — o cliente recebe como áudio gravado, não como arquivo.
import { useEffect, useRef, useState } from 'react';

const TIPOS_PREFERIDOS = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'];

function escolherTipo(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return TIPOS_PREFERIDOS.find(t => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '';
}

function extensao(mime: string): string {
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mp4') || mime.includes('aac')) return 'm4a';
  return 'webm';
}

export function useGravadorAudio() {
  const [gravando, setGravando] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const pedacos = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<any>(null);
  const resolver = useRef<((f: File | null) => void) | null>(null);
  const descartar = useRef(false);

  const limpar = () => {
    clearInterval(timer.current);
    stream.current?.getTracks().forEach(t => t.stop());
    stream.current = null;
    recorder.current = null;
    setGravando(false);
    setSegundos(0);
  };

  useEffect(() => () => { descartar.current = true; try { recorder.current?.stop(); } catch { /* já parado */ } limpar(); }, []);

  /** Começa a gravar. Lança erro com mensagem amigável se o microfone não estiver disponível. */
  const iniciar = async () => {
    if (gravando) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('Este navegador não permite gravar áudio.');
    }
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new Error('Não foi possível usar o microfone. Libere a permissão do microfone para este site.');
    }
    stream.current = s;
    const tipo = escolherTipo();
    const r = tipo ? new MediaRecorder(s, { mimeType: tipo }) : new MediaRecorder(s);
    pedacos.current = [];
    descartar.current = false;
    r.ondataavailable = e => { if (e.data && e.data.size) pedacos.current.push(e.data); };
    r.onstop = () => {
      const mime = (r.mimeType || tipo || 'audio/webm').split(';')[0];
      const blob = new Blob(pedacos.current, { type: mime });
      const arquivo = !descartar.current && blob.size > 0
        ? new File([blob], `audio-${Date.now()}.${extensao(mime)}`, { type: mime })
        : null;
      limpar();
      resolver.current?.(arquivo);
      resolver.current = null;
    };
    recorder.current = r;
    r.start(250);
    setGravando(true);
    setSegundos(0);
    const inicio = Date.now();
    timer.current = setInterval(() => setSegundos(Math.floor((Date.now() - inicio) / 1000)), 250);
  };

  /** Para e devolve o arquivo gravado (null se cancelado ou vazio). */
  const parar = (cancelar = false): Promise<File | null> => new Promise(resolve => {
    if (!recorder.current) { resolve(null); return; }
    descartar.current = cancelar;
    resolver.current = resolve;
    try { recorder.current.stop(); } catch { limpar(); resolve(null); }
  });

  return { gravando, segundos, iniciar, parar };
}

export const formatarDuracao = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * Converte um áudio gravado (OGG/WebM/MP4) para WAV mono 16 kHz, que toca em qualquer celular
 * (iPhone não toca OGG/WebM; Android às vezes não toca MP4). O navegador que gravou sabe decodificar
 * o próprio formato. Se a conversão falhar por qualquer motivo, devolve o arquivo original.
 */
export async function converterParaWav(arquivo: File): Promise<File> {
  try {
    const Ctx: typeof AudioContext | undefined = (window as any).AudioContext || (window as any).webkitAudioContext;
    const OfflineCtx: typeof OfflineAudioContext | undefined = (window as any).OfflineAudioContext || (window as any).webkitOfflineAudioContext;
    if (!Ctx || !OfflineCtx) return arquivo;
    const dados = await arquivo.arrayBuffer();
    const ctx = new Ctx();
    let original: AudioBuffer;
    try {
      // Safari antigo só aceita a forma com callback
      original = await new Promise<AudioBuffer>((ok, erro) => { const p = ctx.decodeAudioData(dados.slice(0), ok, erro); (p as any)?.catch?.(erro); });
    } finally { try { ctx.close(); } catch { /* */ } }
    if (!original || original.duration <= 0) return arquivo;

    const taxa = 16000;
    const total = Math.max(1, Math.ceil(original.duration * taxa));
    const offline = new OfflineCtx(1, total, taxa);
    const fonte = offline.createBufferSource();
    fonte.buffer = original;
    fonte.connect(offline.destination);
    fonte.start();
    const renderizado: AudioBuffer = await new Promise((ok, erro) => { const p: any = offline.startRendering(); p.then?.(ok, erro); (offline as any).oncomplete = (e: any) => ok(e.renderedBuffer); });
    const pcm = renderizado.getChannelData(0);

    const buffer = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buffer);
    const txt = (pos: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i)); };
    txt(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); txt(8, 'WAVE');
    txt(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, taxa, true); v.setUint32(28, taxa * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    txt(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
      const s = Math.max(-1, Math.min(1, pcm[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    const nome = arquivo.name.replace(/\.[^.]+$/, '') + '.wav';
    return new File([buffer], nome, { type: 'audio/wav' });
  } catch (err) {
    console.warn('Conversão de áudio para WAV falhou, enviando o original:', err);
    return arquivo;
  }
}
