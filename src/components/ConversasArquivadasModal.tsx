// Lista das conversas excluídas do CRM (backup em crm_conversas_arquivadas), com "Recuperar".
import React, { useEffect, useState } from 'react';
import { RotateCcw, Loader2 } from 'lucide-react';
import { Modal, cn } from './SharedUI';
import { showAlert, showConfirm } from '../lib/notify';
import { ConversaArquivada, listarConversasArquivadas, recuperarConversa } from '../lib/arquivoConversas';

const formatarData = (iso: string) => {
  try { return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return iso; }
};

export const ConversasArquivadasModal = ({ aberto, onFechar }: { aberto: boolean; onFechar: () => void }) => {
  const [lista, setLista] = useState<ConversaArquivada[] | null>(null);
  const [busca, setBusca] = useState('');
  const [recuperando, setRecuperando] = useState<string | null>(null);

  const carregar = async () => {
    try { setLista(await listarConversasArquivadas()); } catch (err) { console.error(err); setLista([]); }
  };
  useEffect(() => { if (aberto) { setLista(null); carregar(); } }, [aberto]);

  const recuperar = async (c: ConversaArquivada) => {
    if (!(await showConfirm(`Recuperar a conversa de ${c.leadNome || c.phone} (${c.total} mensagens) para o CRM?`))) return;
    setRecuperando(c.id);
    try {
      const n = await recuperarConversa(c.id);
      showAlert(`${n} mensagem(ns) voltaram para o CRM.`);
      await carregar();
    } catch (err) {
      console.error(err);
      showAlert('Não foi possível recuperar a conversa.');
    } finally { setRecuperando(null); }
  };

  const termo = busca.trim().toLowerCase();
  const filtradas = (lista || []).filter(c => !termo || (c.leadNome || '').toLowerCase().includes(termo) || c.phone.includes(termo.replace(/\D/g, '') || '§'));

  return (
    <Modal isOpen={aberto} onClose={onFechar} title="Conversas excluídas (backup)">
      <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
        <p className="text-xs text-white/50">As mensagens destas conversas saíram do CRM, mas estão guardadas aqui. "Recuperar" devolve tudo para a conversa.</p>
        <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar por nome ou telefone"
          className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-primary-500/50" />
        {lista === null ? <p className="text-sm text-white/40 py-4 text-center">Carregando...</p>
          : filtradas.length === 0 ? <p className="text-sm text-white/40 py-4 text-center">Nenhuma conversa excluída.</p>
          : filtradas.map(c => (
            <div key={c.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white/5 border border-white/10">
              <div className="min-w-0">
                <p className="text-sm text-white truncate">{c.leadNome || c.phone}</p>
                <p className="text-[11px] text-white/40">{c.total} mensagens · excluída em {formatarData(c.arquivadoEm)}{c.arquivadoPor ? ` por ${c.arquivadoPor}` : ''}</p>
                {c.restauradoEm && <p className="text-[11px] text-emerald-300">Recuperada em {formatarData(c.restauradoEm)}</p>}
              </div>
              <button type="button" onClick={() => recuperar(c)} disabled={!!recuperando}
                className={cn('shrink-0 h-8 px-3 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40',
                  'bg-white/5 border-white/10 text-white/80 hover:text-white')}>
                {recuperando === c.id ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} Recuperar
              </button>
            </div>
          ))}
      </div>
    </Modal>
  );
};
