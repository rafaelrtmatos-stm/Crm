// Localização e contato recebidos no WhatsApp viram cartões no chat (como no WhatsApp), em vez de texto.
// O servidor guarda essas mensagens como texto (api/_lib/wa-parse.js textoLocalizacao / textoContato):
//   "📍 Localização: Nome — Endereço\nhttps://www.google.com/maps?q=lat,lng"
//   "📇 Contato: Nome\n📞 +55 93 9...\n📞 ..."   (vários contatos separados por linha em branco)
// Aqui só lemos esse texto; mensagem antiga também vira cartão.
import React, { useState } from 'react';
import { MapPin, MessageCircle, Copy, Check, ExternalLink } from 'lucide-react';

export interface Localizacao { titulo: string; nome: string; link: string; lat: number | null; lng: number | null; aoVivo: boolean }
export interface ContatoRecebido { nome: string; fones: string[] }

export function lerLocalizacao(texto?: string | null): Localizacao | null {
  const t = String(texto || '');
  if (!t.startsWith('📍 Localização')) return null;
  const [primeira, ...resto] = t.split('\n');
  const aoVivo = primeira.startsWith('📍 Localização em tempo real');
  const nome = primeira.includes(':') ? primeira.split(':').slice(1).join(':').trim() : '';
  const link = resto.find((l) => /^https?:\/\//.test(l.trim()))?.trim() || '';
  const m = /[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(link);
  return { titulo: aoVivo ? 'Localização em tempo real' : 'Localização', nome, link, lat: m ? Number(m[1]) : null, lng: m ? Number(m[2]) : null, aoVivo };
}

export function lerContatos(texto?: string | null): ContatoRecebido[] | null {
  const t = String(texto || '');
  if (!t.startsWith('📇 Contato')) return null;
  const blocos = t.split(/\n\s*\n/).filter((b) => b.trim().startsWith('📇'));
  const lista = blocos.map((b) => {
    const linhas = b.split('\n');
    const nome = linhas[0].replace(/^📇 Contato:?\s*/, '').trim() || 'Contato';
    const fones = linhas.slice(1).filter((l) => l.startsWith('📞')).map((l) => l.replace(/^📞\s*/, '').trim()).filter(Boolean);
    return { nome, fones };
  });
  return lista.length ? lista : null;
}

// Mapa sem chave de API: um quadrado do OpenStreetMap com o pino no ponto certo.
function tileDe(lat: number, lng: number, z: number) {
  const n = 2 ** z;
  const xf = ((lng + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const yf = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const x = Math.floor(xf), y = Math.floor(yf);
  return { url: `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, px: (xf - x) * 100, py: (yf - y) * 100 };
}

export const CartaoLocalizacao: React.FC<{ loc: Localizacao }> = ({ loc }) => {
  const [mapaFalhou, setMapaFalhou] = useState(false);
  const tile = loc.lat !== null && loc.lng !== null ? tileDe(loc.lat, loc.lng, 16) : null;
  const abrir = loc.link || (loc.lat !== null ? `https://www.google.com/maps?q=${loc.lat},${loc.lng}` : '');
  return (
    <div className="w-[240px] max-w-full rounded-lg overflow-hidden border border-black/10 bg-white text-slate-800">
      <a href={abrir || undefined} target="_blank" rel="noreferrer" className="block relative h-[140px] bg-slate-200 overflow-hidden" title="Abrir no mapa">
        {tile && !mapaFalhou ? (
          // O quadrado é 256 px; mostra ampliado e centralizado no pino.
          <div className="absolute" style={{ width: 256, height: 256, left: `calc(50% - ${(tile.px / 100) * 256}px)`, top: `calc(50% - ${(tile.py / 100) * 256}px)` }}>
            <img src={tile.url} alt="" className="w-full h-full" onError={() => setMapaFalhou(true)} referrerPolicy="no-referrer" />
          </div>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-slate-500 text-xs">Mapa</div>
        )}
        <MapPin size={34} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full text-rose-600 fill-rose-500 drop-shadow" />
        {loc.aoVivo && <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">AO VIVO</span>}
      </a>
      <div className="px-2.5 py-2">
        <div className="font-bold text-[13px] leading-tight">{loc.nome || loc.titulo}</div>
        {loc.nome && <div className="text-[11px] text-slate-500">{loc.titulo}</div>}
      </div>
      {abrir && (
        <a href={abrir} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 py-2 border-t border-black/10 text-[13px] font-bold text-emerald-700 hover:bg-emerald-50">
          <ExternalLink size={14} /> Abrir no mapa
        </a>
      )}
    </div>
  );
};

export const CartaoContatos: React.FC<{ contatos: ContatoRecebido[]; onConversar?: (digitos: string, nome: string) => void }> = ({ contatos, onConversar }) => {
  const [copiado, setCopiado] = useState<string | null>(null);
  const copiar = async (f: string) => {
    try { await navigator.clipboard.writeText(f); setCopiado(f); setTimeout(() => setCopiado(null), 1500); } catch { /* */ }
  };
  return (
    <div className="w-[250px] max-w-full flex flex-col gap-2">
      {contatos.map((c, k) => {
        const principal = c.fones[0] || '';
        const digitos = principal.replace(/\D/g, '');
        return (
          <div key={k} className="rounded-lg overflow-hidden border border-black/10 bg-white text-slate-800">
            <div className="flex items-center gap-2.5 px-2.5 py-2">
              <div className="w-10 h-10 rounded-full bg-slate-300 flex items-center justify-center font-black text-slate-600 shrink-0">{c.nome.charAt(0).toUpperCase()}</div>
              <div className="min-w-0 flex-1">
                <div className="font-bold text-[13px] truncate">{c.nome}</div>
                {c.fones.map((f) => (
                  <button key={f} type="button" onClick={() => copiar(f)} className="flex items-center gap-1 text-[12px] text-slate-500 hover:text-slate-700 cursor-pointer" title="Copiar número">
                    {f} {copiado === f ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                  </button>
                ))}
              </div>
            </div>
            {digitos && onConversar && (
              <button type="button" onClick={() => onConversar(digitos, c.nome)} className="w-full flex items-center justify-center gap-1.5 py-2 border-t border-black/10 text-[13px] font-bold text-emerald-700 hover:bg-emerald-50 cursor-pointer">
                <MessageCircle size={14} /> Conversar
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
};
