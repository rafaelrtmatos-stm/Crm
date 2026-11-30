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
