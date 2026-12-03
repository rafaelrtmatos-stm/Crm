// Campo de pesquisa do funil com as 3 últimas pesquisas.
// Tocar no campo vazio mostra o histórico (guardado no aparelho); tocar num item pesquisa de novo.
// Dá para ignorar e digitar outra coisa. A pesquisa entra no histórico quando se abre um resultado,
// aperta Enter ou sai do campo com algo digitado.
import React, { useState } from 'react';
import { Search, X, History } from 'lucide-react';

const CHAVE = 'crm_busca_funil_historico';
const MAXIMO = 3;

export function lerHistoricoBusca(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, MAXIMO) : [];
  } catch { return []; }
}

export function salvarBuscaNoHistorico(termo: string) {
  const t = termo.trim();
  if (t.length < 2) return;
  try {
    const atual = lerHistoricoBusca().filter((x) => x.toLocaleLowerCase('pt-BR') !== t.toLocaleLowerCase('pt-BR'));
    localStorage.setItem(CHAVE, JSON.stringify([t, ...atual].slice(0, MAXIMO)));
  } catch { /* localStorage bloqueado: segue sem histórico */ }
}

type Props = { value: string; onChange: (v: string) => void; placeholder: string; inputClassName: string };

export const BuscaFunilCampo: React.FC<Props> = ({ value, onChange, placeholder, inputClassName }) => {
  const [focado, setFocado] = useState(false);
  const [historico, setHistorico] = useState<string[]>([]);
  const mostrarHistorico = focado && !value.trim() && historico.length > 0;

  return (
    <div className="relative flex-1 min-w-0">
      <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/40 pointer-events-none" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => { setHistorico(lerHistoricoBusca()); setFocado(true); }}
        onBlur={() => { setFocado(false); salvarBuscaNoHistorico(value); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { salvarBuscaNoHistorico(value); (e.target as HTMLInputElement).blur(); } }}
        placeholder={placeholder}
        enterKeyHint="search"
        className={inputClassName}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
          aria-label="Limpar pesquisa"
        >
          <X size={11} />
        </button>
      )}
      {mostrarHistorico && (
        <div className="absolute left-0 right-0 top-full mt-1 z-[70] bg-[#1a2333] border border-white/10 rounded-xl shadow-2xl p-1">
          <p className="px-2.5 pt-1.5 pb-1 text-[9px] font-black uppercase tracking-widest text-white/40">Pesquisas recentes</p>
          {historico.map((h) => (
            <button
              key={h}
              type="button"
              // onMouseDown (antes do blur do campo), senão o histórico some antes do clique
              onMouseDown={(e) => { e.preventDefault(); onChange(h); }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-xs text-white/80 hover:bg-white/10 cursor-pointer"
            >
              <History size={12} className="text-white/40 shrink-0" />
              <span className="truncate">{h}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
