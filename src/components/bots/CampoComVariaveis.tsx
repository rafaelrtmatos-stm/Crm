// Campo de texto dos bots com lista de variáveis: digitar "{" abre a lista (com busca enquanto digita);
// também há o botão "{ } Variáveis", mais fácil no celular. Escolher insere {chave} no lugar do cursor.
import React, { useMemo, useRef, useState } from 'react';
import { Braces } from 'lucide-react';
import { cn } from '../SharedUI';
import { VARIAVEIS } from '../../lib/variaveis';

export const CampoComVariaveis = ({ value, onChange, rows = 6, className, placeholder }: {
  value: string; onChange: (v: string) => void; rows?: number; className?: string; placeholder?: string;
}) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [aberto, setAberto] = useState(false);
  const [inicioChave, setInicioChave] = useState<number | null>(null); // posição do "{" digitado
  const [busca, setBusca] = useState('');
  const [ativo, setAtivo] = useState(0);

  const lista = useMemo(() => {
    const t = busca.toLowerCase();
    if (!t) return VARIAVEIS;
    // Primeiro as que começam com o que foi digitado, depois as que contêm.
    const comeca = VARIAVEIS.filter(v => v.chave.startsWith(t));
    const contem = VARIAVEIS.filter(v => !v.chave.startsWith(t) && (v.chave.includes(t) || v.descricao.toLowerCase().includes(t)));
    return [...comeca, ...contem];
  }, [busca]);

  const inserir = (chave: string) => {
    const el = ref.current;
    const pos = el?.selectionStart ?? value.length;
    const de = inicioChave ?? pos;
    const novo = `${value.slice(0, de)}{${chave}}${value.slice(pos)}`;
    onChange(novo);
    setAberto(false); setInicioChave(null); setBusca('');
    requestAnimationFrame(() => { if (el) { const c = de + chave.length + 2; el.focus(); el.setSelectionRange(c, c); } });
  };

  const aoDigitar = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const v = e.target.value;
    const pos = e.target.selectionStart ?? v.length;
    onChange(v);
    if (v[pos - 1] === '{') { setInicioChave(pos - 1); setBusca(''); setAtivo(0); setAberto(true); return; }
    if (inicioChave != null) {
      const trecho = v.slice(inicioChave + 1, pos);
      if (pos <= inicioChave || /[^a-z_0-9]/i.test(trecho)) { setAberto(false); setInicioChave(null); return; }
      setBusca(trecho); setAtivo(0);
    }
  };

  const aoTeclar = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!aberto || !lista.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setAtivo(a => (a + 1) % lista.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAtivo(a => (a - 1 + lista.length) % lista.length); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); inserir(lista[ativo].chave); }
    else if (e.key === 'Escape') { setAberto(false); setInicioChave(null); }
  };

  let grupoAnterior = '';
  return (
    <div className="relative">
      <textarea ref={ref} value={value} onChange={aoDigitar} onKeyDown={aoTeclar} rows={rows} placeholder={placeholder}
        onBlur={() => setTimeout(() => { setAberto(false); setInicioChave(null); }, 150)} className={className} />
      <button type="button" onMouseDown={e => e.preventDefault()}
        onClick={() => { setInicioChave(null); setBusca(''); setAtivo(0); setAberto(v => !v); ref.current?.focus(); }}
        className="mt-1 h-7 px-2 rounded-lg bg-white/5 border border-white/10 text-[11px] font-bold text-white/70 hover:text-white flex items-center gap-1">
        <Braces size={12} /> Variáveis
      </button>
      {aberto && (
        <div className="absolute left-0 right-0 z-30 mt-1 max-h-72 overflow-y-auto rounded-xl bg-slate-900 border border-white/15 shadow-2xl p-1" onMouseDown={e => e.preventDefault()}>
          {!lista.length && <p className="text-xs text-white/40 px-2 py-2">Nenhuma variável com "{busca}".</p>}
          {lista.map((v, i) => {
            const cabecalho = !busca && v.grupo !== grupoAnterior ? v.grupo : null;
            grupoAnterior = v.grupo;
            return (
              <React.Fragment key={v.chave}>
                {cabecalho && <p className="text-[10px] uppercase tracking-wider text-white/35 px-2 pt-2 pb-0.5">{cabecalho}</p>}
                <button type="button" onClick={() => inserir(v.chave)} onMouseEnter={() => setAtivo(i)}
                  className={cn('w-full text-left px-2 py-1.5 rounded-lg flex items-baseline gap-2', i === ativo ? 'bg-white/10' : 'hover:bg-white/5')}>
                  <code className="text-[11px] text-amber-200 shrink-0">{`{${v.chave}}`}</code>
                  <span className="text-[11px] text-white/60 truncate">{v.descricao} · <i className="text-white/40">{v.exemplo}</i></span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
};
