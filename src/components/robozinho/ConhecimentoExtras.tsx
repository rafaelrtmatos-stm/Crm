// Aba Conhecimento — partes novas: respostas de exemplo, aprendidos automaticamente e arquivos/links.
// (Os blocos de memória e os produtos do PDV continuam no RobozinhoRafaModule.tsx.)
import React, { useEffect, useRef, useState } from 'react';
import { MessageSquareText, Sparkles, Link2, FileUp, Trash2, RefreshCw, GraduationCap } from 'lucide-react';
import { GlassCard, Button, Badge, cn } from '../SharedUI';
import { showAlert, showConfirm } from '../../lib/notify';
import { ListaConhecimento, TituloSecao, inputCls } from './ui';
import { ItemConhecimento, listarConhecimento, excluirConhecimento, assinarConhecimento } from '../../lib/robozinhoAgente';

const MAX_PDF_BYTES = 3 * 1024 * 1024; // a Vercel aceita até ~4,5 MB no corpo; base64 aumenta ~33%

const dataCurta = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
};

const AprendidosAutomaticamente = () => {
  const [itens, setItens] = useState<ItemConhecimento[]>([]);
  useEffect(() => {
    const carregar = () => listarConhecimento(['empresa'])
      .then(lista => setItens(lista.filter(i => i.campos?.origem === 'auto_aprendizado')))
      .catch(err => console.error('[robozinho] erro ao carregar aprendidos:', err));
    carregar();
    return assinarConhecimento(carregar);
  }, []);

  const excluir = async (id: string) => {
    if (!(await showConfirm('Apagar este aprendizado? O Robozinho deixa de usar essa informação.'))) return;
    try { await excluirConhecimento(id); } catch { showAlert('Não foi possível apagar.'); }
  };

  return (
    <div className="space-y-3">
      <TituloSecao icon={Sparkles} titulo={`Aprendidos automaticamente (${itens.length})`}
        descricao="O que o Robozinho percebeu sozinho nas mensagens dos clientes (só o assunto — preço e estoque continuam vindo do PDV). Apague o que não fizer sentido." />
      {itens.length === 0 ? (
        <GlassCard className="p-5 text-xs text-white/40">Nada aprendido ainda. Aparece aqui quando um cliente mandar uma mensagem com assunto comercial e o aprendizado estiver ligado.</GlassCard>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {itens.map(i => (
            <GlassCard key={i.id} className="p-4 border border-white/10 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <p className="text-xs font-black text-white">{i.titulo || 'Sem título'}</p>
                  <div className="flex flex-wrap gap-1">
                    {i.campos?.setor && <Badge variant="outline" className="text-[9px]">{i.campos.setor}</Badge>}
                    {i.campos?.categoria && <Badge variant="outline" className="text-[9px]">{i.campos.categoria}</Badge>}
                  </div>
                </div>
                <button onClick={() => excluir(i.id)} className="p-1.5 text-white/40 hover:text-rose-400 shrink-0" title="Apagar"><Trash2 size={13} /></button>
              </div>
              <p className="text-xs text-white/60 line-clamp-3">{i.conteudo}</p>
              <p className="text-[10px] text-white/30">{dataCurta(i.createdAt)}</p>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
};

const ArquivosELinks = ({ userId }: { userId?: string }) => {
  const [itens, setItens] = useState<ItemConhecimento[]>([]);
  const [url, setUrl] = useState('');
  const [enviando, setEnviando] = useState(false);
  const inputArquivo = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const carregar = () => listarConhecimento(['arquivo']).then(setItens).catch(err => console.error('[robozinho] erro ao carregar arquivos:', err));
    carregar();
    return assinarConhecimento(carregar);
  }, []);

  const enviar = async (corpo: Record<string, any>) => {
    setEnviando(true);
    try {
      const resp = await fetch('/api/ai?rota=conhecimento-arquivo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify(corpo),
      });
      const dados = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(dados?.error || 'Falha ao ler o conteúdo.');
      showAlert(`Pronto! O Robozinho leu ${Number(dados.caracteres || 0).toLocaleString('pt-BR')} caracteres.`);
      setUrl('');
    } catch (err: any) {
      showAlert(err?.message || 'Não foi possível ler esse conteúdo.');
    } finally {
      setEnviando(false);
    }
  };

  const adicionarLink = () => {
    const u = url.trim();
    if (!/^https?:\/\//i.test(u)) { showAlert('Cole um link começando com http:// ou https://'); return; }
    enviar({ tipo: 'link', url: u });
  };

  const escolherPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const arquivo = e.target.files?.[0];
    e.target.value = '';
    if (!arquivo) return;
    if (!/\.pdf$/i.test(arquivo.name)) { showAlert('Envie um arquivo PDF.'); return; }
    if (arquivo.size > MAX_PDF_BYTES) { showAlert('PDF muito grande (limite de 3 MB).'); return; }
    const base64 = await new Promise<string>((ok, falha) => {
      const leitor = new FileReader();
      leitor.onload = () => ok(String(leitor.result).split(',')[1] || '');
      leitor.onerror = () => falha(leitor.error);
      leitor.readAsDataURL(arquivo);
    });
    enviar({ tipo: 'pdf', nome: arquivo.name, base64 });
  };

  const excluir = async (id: string) => {
    if (!(await showConfirm('Remover este arquivo/link do conhecimento?'))) return;
    try { await excluirConhecimento(id); } catch { showAlert('Não foi possível remover.'); }
  };

  return (
    <div className="space-y-3">
      <TituloSecao icon={Link2} titulo={`Arquivos e links (${itens.length})`}
        descricao="Envie um PDF (tabela de preços, catálogo) ou cole um link. O Robozinho lê o texto e usa nas respostas." />
      <GlassCard className="p-4 border border-white/10 flex flex-col sm:flex-row gap-2">
        <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." className={cn(inputCls, 'flex-1')} disabled={enviando}
          onKeyDown={e => { if (e.key === 'Enter') adicionarLink(); }} />
        <Button icon={enviando ? RefreshCw : Link2} onClick={adicionarLink} disabled={enviando} className={enviando ? '[&>svg]:animate-spin' : ''}>Adicionar link</Button>
        <Button variant="secondary" icon={FileUp} onClick={() => inputArquivo.current?.click()} disabled={enviando}>Enviar PDF</Button>
        <input ref={inputArquivo} type="file" accept="application/pdf,.pdf" className="hidden" onChange={escolherPdf} />
      </GlassCard>
      {itens.length > 0 && (
        <div className="space-y-2">
          {itens.map(i => (
            <GlassCard key={i.id} className="p-3 border border-white/10 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-bold text-white truncate">{i.titulo}</p>
                <p className="text-[10px] text-white/40 truncate">
                  {i.campos?.url ? i.campos.url : 'PDF'} · {Number(i.campos?.caracteres || i.conteudo.length).toLocaleString('pt-BR')} caracteres · {dataCurta(i.createdAt)}
                </p>
              </div>
              <button onClick={() => excluir(i.id)} className="p-1.5 text-white/40 hover:text-rose-400 shrink-0" title="Remover"><Trash2 size={13} /></button>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
};

export const ConhecimentoExtras = ({ userId, userName }: { userId?: string; userName?: string }) => (
  <div className="space-y-8">
    <ListaConhecimento
      tipo="ensinado" icon={GraduationCap} titulo="Ensinado na conversa" autor={userName}
      descricao="O que você ensinou no modo Ensinar do Testar Robozinho, por assunto. É o conhecimento mais atual: vale mais que o catálogo e a memória."
      rotuloTitulo="Assunto" rotuloConteudo="O que vale hoje"
      placeholderTitulo="Cartão de visita – preço"
      placeholderConteudo="1000 cartões em couchê 300g: R$ 300 à vista."
      vazio="Nada ensinado ainda. Use o modo Ensinar no Testar Robozinho ou clique em Adicionar."
    />
    <ListaConhecimento
      tipo="exemplo" icon={MessageSquareText} titulo="Respostas de exemplo" autor={userName}
      descricao="Perguntas que os clientes fazem e como vocês gostam de responder. O Robozinho usa como modelo."
      rotuloTitulo="Pergunta do cliente" rotuloConteudo="Resposta ideal"
      placeholderTitulo="Vocês fazem adesivo para carro?"
      placeholderConteudo="Fazemos sim! Adesivo em vinil com recorte, aplicação no local. Me manda a medida e uma foto do carro que já te passo o orçamento."
      vazio="Nenhuma resposta de exemplo ainda. Clique em Adicionar."
    />
    <ArquivosELinks userId={userId} />
    <AprendidosAutomaticamente />
  </div>
);
