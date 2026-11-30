// Peças visuais compartilhadas pelas abas do Robozinho Rafa (mesmo estilo do resto do módulo).
import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Save, Search } from 'lucide-react';
import { GlassCard, Button, Modal, cn } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import {
  ItemConhecimento, TipoConhecimento, listarConhecimento, salvarConhecimento, excluirConhecimento, assinarConhecimento,
} from '../../lib/robozinhoAgente';

export const inputCls = 'w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-sm text-white placeholder:text-white/30 outline-none focus:border-primary-400';
export const labelCls = 'text-[10px] font-black uppercase text-white/40 tracking-wider block mb-1';

export const Toggle = ({ ligado, onChange, disabled }: { ligado: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={() => onChange(!ligado)}
    aria-pressed={ligado}
    className={cn('w-12 h-7 rounded-full transition-all relative shrink-0', ligado ? 'bg-primary-500' : 'bg-white/10', disabled && 'opacity-40 cursor-not-allowed')}
  >
    <span className={cn('absolute top-1 w-5 h-5 rounded-full bg-white transition-all', ligado ? 'left-6' : 'left-1')} />
  </button>
);

export const LinhaToggle = ({ titulo, descricao, ligado, onChange, borda = true }: { titulo: string; descricao?: string; ligado: boolean; onChange: (v: boolean) => void; borda?: boolean }) => (
  <div className={cn('flex items-center justify-between gap-4', borda && 'pt-4 border-t border-white/5')}>
    <div>
      <p className="text-sm font-bold text-white">{titulo}</p>
      {descricao && <p className="text-[10px] text-white/40">{descricao}</p>}
    </div>
    <Toggle ligado={ligado} onChange={onChange} />
  </div>
);

export const TituloSecao = ({ icon: Icon, titulo, descricao, acao }: { icon: any; titulo: string; descricao?: string; acao?: React.ReactNode }) => (
  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
    <div>
      <h3 className="text-sm font-black uppercase text-white tracking-widest flex items-center gap-2">
        <Icon size={16} className="text-primary-400" /> {titulo}
      </h3>
      {descricao && <p className="text-[11px] text-white/40 mt-1">{descricao}</p>}
    </div>
    {acao}
  </div>
);

// Lista com cadastro/edição de itens de conhecimento de um tipo (respostas de exemplo, regras).
export const ListaConhecimento = ({
  tipo, icon, titulo, descricao, rotuloTitulo, rotuloConteudo, placeholderTitulo, placeholderConteudo, vazio, autor,
}: {
  tipo: TipoConhecimento; icon: any; titulo: string; descricao: string;
  rotuloTitulo: string; rotuloConteudo: string; placeholderTitulo: string; placeholderConteudo: string; vazio: string; autor?: string;
}) => {
  const [itens, setItens] = useState<ItemConhecimento[]>([]);
  const [busca, setBusca] = useState('');
  const [form, setForm] = useState<{ id?: string; titulo: string; conteudo: string } | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    const carregar = () => listarConhecimento([tipo]).then(setItens).catch(err => console.error(`[robozinho] erro ao carregar ${tipo}:`, err));
    carregar();
    return assinarConhecimento(carregar);
  }, [tipo]);

  const filtrados = itens.filter(i => !busca.trim() || `${i.titulo} ${i.conteudo}`.toLowerCase().includes(busca.toLowerCase()));

  const salvar = async () => {
    if (!form || !form.titulo.trim() || !form.conteudo.trim()) { showAlert('Preencha os dois campos.'); return; }
    setSalvando(true);
    try {
      await salvarConhecimento({ id: form.id, tipo, titulo: form.titulo, conteudo: form.conteudo }, autor);
      setForm(null);
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível salvar.');
    } finally {
      setSalvando(false);
    }
  };

  const excluir = async (id: string) => {
    if (!(await showConfirm('Excluir este item?'))) return;
    try { await excluirConhecimento(id); } catch { showAlert('Não foi possível excluir.'); }
  };

  return (
    <div className="space-y-3">
      <TituloSecao icon={icon} titulo={`${titulo} (${itens.length})`} descricao={descricao}
        acao={<Button icon={Plus} onClick={() => setForm({ titulo: '', conteudo: '' })}>Adicionar</Button>} />
      {itens.length > 3 && (
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/30" />
          <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Pesquisar" className={cn(inputCls, 'pl-9')} />
        </div>
      )}
      {filtrados.length === 0 ? (
        <GlassCard className="p-5 text-xs text-white/40">{vazio}</GlassCard>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtrados.map(i => (
            <GlassCard key={i.id} className="p-4 border border-white/10 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-black text-white">{i.titulo}</p>
                <div className="flex gap-1 shrink-0">
                  <button onClick={() => setForm({ id: i.id, titulo: i.titulo, conteudo: i.conteudo })} className="p-1.5 text-white/40 hover:text-white" title="Editar"><Pencil size={13} /></button>
                  <button onClick={() => excluir(i.id)} className="p-1.5 text-white/40 hover:text-rose-400" title="Excluir"><Trash2 size={13} /></button>
                </div>
              </div>
              <p className="text-xs text-white/60 whitespace-pre-wrap line-clamp-4">{i.conteudo}</p>
            </GlassCard>
          ))}
        </div>
      )}
      {form && (
        <Modal isOpen onClose={() => setForm(null)} title={form.id ? `Editar — ${titulo}` : `Adicionar — ${titulo}`}>
          <div className="space-y-4 pt-2">
            <div>
              <label className={labelCls}>{rotuloTitulo} *</label>
              <input value={form.titulo} onChange={e => setForm({ ...form, titulo: e.target.value })} placeholder={placeholderTitulo} className={inputCls} autoFocus />
            </div>
            <div>
              <label className={labelCls}>{rotuloConteudo} *</label>
              <textarea value={form.conteudo} onChange={e => setForm({ ...form, conteudo: e.target.value })} rows={6} placeholder={placeholderConteudo} className={cn(inputCls, 'resize-none leading-relaxed')} />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
              <Button variant="secondary" onClick={() => setForm(null)}>Cancelar</Button>
              <Button icon={Save} onClick={salvar} disabled={salvando}>{salvando ? 'Salvando...' : 'Salvar'}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

// Campo de texto que só salva quando o usuário sai do campo (evita gravar no banco a cada letra).
export const CampoTexto = ({ valor, onSalvar, linhas, placeholder, className }: { valor: string; onSalvar: (v: string) => void; linhas?: number; placeholder?: string; className?: string }) => {
  const [local, setLocal] = useState(valor);
  useEffect(() => { setLocal(valor); }, [valor]);
  const sair = () => { if (local !== valor) onSalvar(local); };
  return linhas
    ? <textarea value={local} onChange={e => setLocal(e.target.value)} onBlur={sair} rows={linhas} placeholder={placeholder} className={cn(inputCls, 'resize-y leading-relaxed', className)} />
    : <input value={local} onChange={e => setLocal(e.target.value)} onBlur={sair} placeholder={placeholder} className={cn(inputCls, className)} />;
};
