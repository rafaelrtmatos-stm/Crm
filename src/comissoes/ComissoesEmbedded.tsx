/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Versão "embutida" do app de Comissões, pra rodar dentro do sistema principal
// (menu lateral), sem virar página cheia. Reaproveita os mesmos componentes e a
// mesma lógica de dados do app completo (src/comissoes/ComissoesApp.tsx), só
// troca o wrapper de "página" (min-h-screen) por um wrapper que ocupa o espaço
// disponível dentro da área de conteúdo do sistema.

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ServiceItem, UserSettings } from './types';
import {
  Colaborador,
  Desconto,
  getServicesFromSupabase,
  saveServiceToSupabase,
  inserirServicosDeNota,
  excluirServicosDuplicadosParaLixeira,
  deleteServiceFromSupabase,
  deleteServicesBatchFromSupabase,
  retirarServicoDaComissaoParaServicos,
  saveColaboradorSettings,
  colaboradorToUserSettings,
  calculateSummaryStats,
  mapColaboradorRow,
  getDescontosFromSupabase,
  lancarComissoesComoCustoDaNota,
  batchSaveServicesToSupabase,
} from './utils/supabaseStorage';
import { supabase } from '../supabase';
import { useApp } from '../AppContext';
import { showConfirm } from '../lib/notify';
import { ColaboradorLogin } from './ColaboradorLogin';
import { useSyncWithCrmTheme } from './utils/useSyncCrmTheme';
import { Header } from './components/Header';
import { Dashboard } from './components/Dashboard';
import { ServiceTable } from './components/ServiceTable';
import { WeeklyCalendarView } from './components/WeeklyCalendarView';
import { ReportsView } from './components/ReportsView';
import { ServiceModal } from './components/ServiceModal';
import { SettingsModal } from './components/SettingsModal';
import { ServicosAgendados } from './components/ServicosAgendados';
import { DescontosView } from './components/DescontosView';
import { MeuPontoView } from './components/MeuPontoView';
import { MeuSalarioView } from './components/MeuSalarioView';
import { NotaDetalhe, NotaSelecionadoItem } from './components/NotaDetalheModal';
import { CheckCircle2 } from 'lucide-react';
import { getTodayISO } from './utils/dateHelpers';
import './comissoes-theme.css';

// Sessão própria (não mexe na sessão do colaborador usada em /comissoes)
const COLABORADOR_SESSION_KEY = 'rpro_comissoes_colaborador_id_menu';

export default function ComissoesEmbedded({ presetColaborador }: { presetColaborador?: Colaborador } = {}) {
  const [colaborador, setColaborador] = useState<Colaborador | null>(presetColaborador ?? null);
  const [checkingSession, setCheckingSession] = useState(!presetColaborador);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const [services, setServices] = useState<ServiceItem[]>([]);
  const [descontos, setDescontos] = useState<Desconto[]>([]);
  const [userSettings, setUserSettings] = useState<UserSettings>(() => {
    if (presetColaborador) {
      return colaboradorToUserSettings(presetColaborador);
    }
    return {
      userName: '', userRole: '', baseSalary: 0, defaultCommissionRate: 10, weeklyGoal: 0, themePreference: 'dark',
    };
  });
  const [loadingData, setLoadingData] = useState(false);

  const [activeTab, setActiveTab] = useState<'dashboard' | 'weekly' | 'table' | 'reports' | 'servicos' | 'descontos' | 'ponto' | 'salario'>('dashboard');
  // So o admin (veio de "Ver Painel" no painel de Comissoes do CRM, com presetColaborador
  // preenchido) pode criar/editar/excluir desconto -- o colaborador (login proprio, seja
  // aqui no menu embutido ou em /comissoes) so enxerga, nunca escreve.
  // Agora o modo de edição vale só para admin de verdade (presetColaborador E user.isAdmin).
  const { user } = useApp();
  const isAdmin = !!presetColaborador && !!user?.isAdmin;
  // Não-admin vendo o painel de um funcionário (preset): somente leitura. A única escrita permitida
  // é o funcionário de comissão (fixo + comissão) adicionar serviço.
  const readOnlyView = !!presetColaborador && !isAdmin;
  // Para não-admin, só no painel do PRÓPRIO funcionário (conta anexada) e se ele for de comissão.
  const podeAdicionarServico = !readOnlyView || (colaborador?.modalidadeRemuneracao === 'fixo_comissao' && !!user?.colaboradorId && colaborador?.id === user.colaboradorId);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceItem | null>(null);
  const [modalInitialDate, setModalInitialDate] = useState<string | undefined>(undefined);
  const [modalHeaderOverride, setModalHeaderOverride] = useState<{ title: string; subtitle: string } | undefined>(undefined);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  // Id do serviço a destacar na Planilha ao chegar via clique num item da lista do
  // Dashboard ("Serviços no Período") -- ver handleGoToServiceInTable abaixo.
  const [highlightServiceId, setHighlightServiceId] = useState<string | null>(null);
  const handleGoToServiceInTable = (serviceId: string) => {
    setHighlightServiceId(serviceId);
    setActiveTab('table');
  };

  const handleGoToPullFromNote = () => {
    setActiveTab('servicos');
    showToast('Selecione uma nota para adicionar os itens de serviço.');
  };

  useEffect(() => {
    // Modo "visão do admin": o colaborador já vem escolhido de fora (Configurações > Comissões),
    // sem precisar de login/senha. Não mexe em nenhuma sessão salva no navegador.
    if (presetColaborador) { setColaborador(presetColaborador); setCheckingSession(false); return; }

    const savedId = localStorage.getItem(COLABORADOR_SESSION_KEY);
    if (!savedId) { setCheckingSession(false); return; }
    import('../supabase').then(async ({ supabase }) => {
      const { data } = await supabase.from('colaboradores').select('*').eq('id', savedId).eq('ativo', true).maybeSingle();
      if (data) {
        setColaborador(mapColaboradorRow(data));
      } else {
        localStorage.removeItem(COLABORADOR_SESSION_KEY);
      }
      setCheckingSession(false);
    });
  }, [presetColaborador]);

  // Dentro do CRM, o modulo de Comissoes nao usa mais o tema salvo por
  // colaborador — ele segue o tema claro/escuro do CRM principal (ver hook).
  useSyncWithCrmTheme();

  useEffect(() => {
    if (!colaborador) return;
    setUserSettings(colaboradorToUserSettings(colaborador));
  }, [colaborador]);

  // Busca os serviços só quando o colaborador em si muda (não a cada
  // atualização de campo dele), pra não ficar recarregando/piscando a tela
  // toda vez que salário/meta/tema mudam em tempo real.
  useEffect(() => {
    if (!colaborador) return;
    setLoadingData(true);
    getServicesFromSupabase(colaborador.id).then((list) => {
      setServices(list);
      setLoadingData(false);
    });
    getDescontosFromSupabase(colaborador.id).then(setDescontos);
  }, [colaborador?.id]);

  // Tempo real: reflete na hora qualquer alteração feita em outro lugar
  // (o próprio colaborador lançando um serviço em /comissoes pelo celular,
  // outro admin editando salário/meta/nome, etc.), sem precisar recarregar.
  useEffect(() => {
    if (!colaborador?.id) return;
    const colaboradorId = colaborador.id;

    const servicosChannel = supabase
      .channel(`comissoes-servicos-${colaboradorId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'comissoes_servicos', filter: `colaborador_id=eq.${colaboradorId}` },
        (payload: any) => {
          // Em tempo real: se algum serviço foi excluído ou marcado como soft-delete, remove imediatamente da tela
          if (payload?.eventType === 'DELETE' || (payload?.eventType === 'UPDATE' && payload.new?.deleted_at)) {
            const delId = payload.old?.id || payload.new?.id;
            if (delId) {
              setServices((prev) => prev.filter((s) => s.id !== delId));
            }
          }
          getServicesFromSupabase(colaboradorId).then(setServices);
        }
      )
      .subscribe();

    const descontosChannel = supabase
      .channel(`comissoes-descontos-${colaboradorId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'comissoes_descontos', filter: `colaborador_id=eq.${colaboradorId}` },
        () => { getDescontosFromSupabase(colaboradorId).then(setDescontos); }
      )
      .subscribe();

    const colaboradorChannel = supabase
      .channel(`comissoes-colaborador-${colaboradorId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'colaboradores', filter: `id=eq.${colaboradorId}` },
        (payload: any) => {
          if (payload.eventType === 'DELETE') {
            showToast('Este colaborador foi removido.');
            setColaborador(null);
            setServices([]);
            return;
          }
          if (!payload.new) return;
          setColaborador(mapColaboradorRow(payload.new));
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(servicosChannel);
      supabase.removeChannel(descontosChannel);
      supabase.removeChannel(colaboradorChannel);
    };
  }, [colaborador?.id]);

  const handleLoginSuccess = (c: Colaborador) => {
    localStorage.setItem(COLABORADOR_SESSION_KEY, c.id);
    setColaborador(c);
  };

  const handleLogout = () => {
    if (presetColaborador) return; // visão do admin não tem sessão própria pra deslogar
    localStorage.removeItem(COLABORADOR_SESSION_KEY);
    setColaborador(null);
    setServices([]);
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const handleSaveSettings = async (newSettings: UserSettings) => {
    if (!colaborador || readOnlyView) return;
    setUserSettings(newSettings);
    const ok = await saveColaboradorSettings(colaborador.id, newSettings);
    showToast(ok ? 'Configurações salvas com sucesso!' : 'Não foi possível salvar.');
  };

  const handleSaveService = async (savedItem: ServiceItem) => {
    if (!colaborador) return;
    const exists = services.some((s) => s.id === savedItem.id);
    if (readOnlyView && (exists || !podeAdicionarServico)) { showToast('Sem permissão para editar serviços.'); return; }
    const saved = await saveServiceToSupabase(colaborador.id, savedItem, !exists);
    if (!saved) { showToast('Não foi possível salvar o serviço.'); return; }
    setServices((prev) => (exists ? prev.map((s) => (s.id === saved.id ? saved : s)) : [saved, ...prev]));
    showToast(exists ? 'Serviço atualizado com sucesso!' : 'Novo serviço adicionado!');
    setEditingService(null);
  };

  const handleBatchUpdateServices = async (updatedItems: ServiceItem[]) => {
    if (!colaborador || updatedItems.length === 0 || readOnlyView) return;
    try {
      const savedList = await batchSaveServicesToSupabase(colaborador.id, updatedItems);
      if (savedList.length > 0) {
        const savedMap = new Map(savedList.map((s) => [s.id, s]));
        setServices((prev) => prev.map((s) => savedMap.get(s.id) || s));
        showToast(`${savedList.length} ${savedList.length === 1 ? 'serviço da nota atualizado' : 'serviços da nota atualizados'} com sucesso!`);
      }
    } catch (err) {
      console.error('Erro ao atualizar serviços da nota em lote:', err);
      showToast('Erro ao atualizar serviços da nota.');
    }
  };

  // Exclusão otimista em lote: some na hora (0ms) da lista e da agenda em tempo real
  const handleDeleteServices = async (ids: string[]) => {
    if (!ids || ids.length === 0 || readOnlyView) return;
    const itemsToDelete = services.filter((s) => ids.includes(s.id));
    if (itemsToDelete.length === 0) return;

    const hasOrigemNota = itemsToDelete.some((s) => s.origemNotaId);
    const msg = itemsToDelete.length === 1
      ? (itemsToDelete[0].origemNotaId
          ? 'Tirar esse serviço da planilha? Ele voltará a ficar disponível na nota, na aba Serviços.'
          : 'Deseja realmente excluir este serviço da planilha? Ele fica disponível na Lixeira por 30 dias.')
      : `Excluir os ${itemsToDelete.length} serviços desta nota da sua lista? ${hasOrigemNota ? 'Eles voltarão a ficar disponíveis na aba Serviços.' : 'Eles ficam disponíveis na Lixeira por 30 dias.'}`;

    let confirmed = false;
    try {
      confirmed = await showConfirm(msg);
    } catch {
      confirmed = window.confirm(msg);
    }
    if (!confirmed) return;

    const idsSet = new Set(ids);
    // REMOÇÃO OTIMISTA IMEDIATA (0ms)
    setServices((prev) => prev.filter((s) => !idsSet.has(s.id)));

    try {
      const servicosDeNota = itemsToDelete.filter((item) => !!item.origemNotaId);
      const idsManuais = itemsToDelete.filter((item) => !item.origemNotaId).map((item) => item.id);
      let anyFailed = false;

      // Pedido puxado de uma nota: sai da comissão e volta imediatamente para a aba Serviços.
      // Não usa deleteServiceFromSupabase, pois essa função manda lançamentos manuais para a Lixeira.
      for (const item of servicosDeNota) {
        const okOrigem = await retirarServicoDaComissaoParaServicos(item.id);
        if (!okOrigem) anyFailed = true;
      }

      // Lançamentos manuais continuam com o comportamento original de Lixeira.
      if (idsManuais.length > 0) {
        const okManuais = await deleteServicesBatchFromSupabase(idsManuais);
        if (!okManuais) {
          for (const item of itemsToDelete.filter((i) => !i.origemNotaId)) {
            const okSingle = await deleteServiceFromSupabase(item.id);
            if (!okSingle) anyFailed = true;
          }
        }
      }

      if (anyFailed) {
        setServices((prev) => {
          const currentIds = new Set(prev.map(s => s.id));
          const restored = itemsToDelete.filter(i => !currentIds.has(i.id));
          return [...restored, ...prev];
        });
        showToast('Não foi possível excluir alguns serviços.');
        return;
      }

      showToast(hasOrigemNota ? 'Serviço removido da planilha. Disponível de novo na aba Serviços.' : 'Serviço movido para a Lixeira.');
    } catch (err) {
      setServices((prev) => {
        const currentIds = new Set(prev.map(s => s.id));
        const restored = itemsToDelete.filter(i => !currentIds.has(i.id));
        return [...restored, ...prev];
      });
      showToast('Erro ao excluir serviço.');
    }
  };

  // Exclusão em lote dos serviços DUPLICADOS marcados na planilha (soft-delete -> Lixeira, 30 dias).
  // Não devolve o item pra aba Serviços e não mexe no custo extra da nota: o original continua valendo.
  const handleDeleteDuplicates = async (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    const itemsToDelete = services.filter((s) => ids.includes(s.id));
    if (itemsToDelete.length === 0) return;

    // Aviso extra se a seleção leva TODAS as linhas de algum item (a comissão dele some por completo).
    const chaveDe = (s: ServiceItem) => `${s.origemNotaId}#${s.origemItemIndex ?? ''}`;
    const selecionadasPorGrupo = new Map<string, number>();
    itemsToDelete.forEach((s) => selecionadasPorGrupo.set(chaveDe(s), (selecionadasPorGrupo.get(chaveDe(s)) || 0) + 1));
    const apagaGrupoInteiro = Array.from(selecionadasPorGrupo.entries()).some(([chave, qtd]) =>
      services.filter((s) => s.origemNotaId && s.status !== 'CANCELADO' && chaveDe(s) === chave).length <= qtd
    );
    const msg = `Excluir ${itemsToDelete.length} ${itemsToDelete.length === 1 ? 'serviço duplicado' : 'serviços duplicados'}? Eles vão para a Lixeira (30 dias).` +
      (apagaGrupoInteiro ? ' ATENÇÃO: entre os selecionados há item com TODAS as linhas marcadas — a comissão dele some por completo.' : '');

    let confirmed = false;
    try {
      confirmed = await showConfirm(msg);
    } catch {
      confirmed = window.confirm(msg);
    }
    if (!confirmed) return;

    const idsSet = new Set(ids);
    setServices((prev) => prev.filter((s) => !idsSet.has(s.id)));
    const ok = await excluirServicosDuplicadosParaLixeira(ids);
    if (!ok) {
      setServices((prev) => {
        const currentIds = new Set(prev.map((s) => s.id));
        return [...itemsToDelete.filter((i) => !currentIds.has(i.id)), ...prev];
      });
      showToast('Não foi possível excluir as duplicadas.');
      return;
    }
    showToast(itemsToDelete.length === 1 ? 'Duplicada movida para a Lixeira.' : `${itemsToDelete.length} duplicadas movidas para a Lixeira.`);
  };

  const handleDeleteService = async (id: string) => {
    await handleDeleteServices([id]);
  };

  const handleEditService = (service: ServiceItem) => {
    if (readOnlyView) return;
    setEditingService(service);
    setModalHeaderOverride(undefined);
    setIsAddModalOpen(true);
  };

  // Ponto único ao clicar em "+ ADICIONAR SERVIÇO". Checa o modo do colaborador:
  // - "livre": abre o modal de lançamento manual (comportamento atual)
  // - "somente_nota": vai direto pra aba Serviços (lista de notas pra puxar itens)
  const handleOpenAddModal = (dateISO?: string) => {
    if (!podeAdicionarServico) return;
    if (colaborador?.modoLancamentoComissao === 'somente_nota') {
      setActiveTab('servicos');
      showToast('Selecione uma nota para adicionar os itens de serviço.');
      return;
    }
    setEditingService(null);
    setModalInitialDate(dateISO);
    setModalHeaderOverride(undefined);
    setIsAddModalOpen(true);
  };

  // Adiciona, de uma vez, os itens marcados pelo colaborador na nota agendada (aba
  // "Serviços") direto na tabela dele — o valor de cada item já vem revisado/editado
  // de lá. Quando é só 1 item, some direto sem precisar abrir mais nada.
  const handleAddItemsFromNota = async (items: NotaSelecionadoItem[], nota: NotaDetalhe, dataSelecionada: string): Promise<boolean> => {
    if (!colaborador || items.length === 0 || !podeAdicionarServico) return false;
    const dataAgendada = dataSelecionada || getTodayISO();
    const commissionPercent = userSettings.defaultCommissionRate;

    const itensParaInserir = items.map((item) => {
      const productionValue = Number((item.value || 0).toFixed(2));
      const commissionValue = Number(((productionValue * commissionPercent) / 100).toFixed(2));
      return {
        date: dataAgendada,
        clientName: nota.customer_name || '',
        serviceType: item.name,
        quantity: item.quantity,
        unitPrice: item.quantity ? Number((productionValue / item.quantity).toFixed(2)) : productionValue,
        productionValue,
        commissionPercent,
        commissionValue,
        notes: `Adicionado da nota #${nota.id.slice(-6).toUpperCase()}`,
        origemNotaId: nota.id,
        origemItemIndex: item.idx,
      };
    });

    const { salvos, erro } = await inserirServicosDeNota(colaborador.id, itensParaInserir);
    if (salvos.length === 0) {
      showToast(erro ? `Não foi possível adicionar: ${erro}` : 'Não foi possível adicionar o(s) serviço(s).');
      return false;
    }
    setServices((prev) => {
      const ids = new Set(salvos.map((s) => s.id));
      return [...salvos, ...prev.filter((s) => !ids.has(s.id))];
    });
    showToast(salvos.length > 1 ? `${salvos.length} serviços adicionados!` : 'Serviço adicionado!');

    // Lança a comissão de cada item puxado como Custo Extra na nota de origem (aba "Custos
    // da Nota" do PDV), pra já abater no Lucro Líquido sem o Admin lançar mão de obra na mão.
    const comissoes = salvos.map((s) => ({
      colaboradorId: colaborador.id,
      colaboradorNome: colaborador.nome,
      itemIndex: s.origemItemIndex,
      descricao: `Comissão ${colaborador.nome} — ${s.serviceType} (${s.commissionPercent}%)`,
      valor: s.commissionValue,
      data: s.date,
    }));
    lancarComissoesComoCustoDaNota(nota.id, comissoes);
    return true;
  };

  const summaryStats = useMemo(() => calculateSummaryStats(services, userSettings.baseSalary, userSettings), [services, userSettings]);

  const todayStats = useMemo(() => {
    const todayStr = getTodayISO();
    const todayServices = services.filter((s) => s.date === todayStr && s.status !== 'CANCELADO');
    return {
      production: todayServices.reduce((acc, s) => acc + s.productionValue, 0),
      commission: todayServices.reduce((acc, s) => acc + s.commissionValue, 0),
      count: todayServices.length,
    };
  }, [services]);

  if (checkingSession) {
    return (
      <div className="comissoes-app h-full min-h-[420px] flex items-center justify-center">
        <p className="text-[var(--text-muted)] text-sm">Carregando...</p>
      </div>
    );
  }

  if (!colaborador) {
    return <ColaboradorLogin onLoginSuccess={handleLoginSuccess} embedded />;
  }

  return (
    <div ref={wrapperRef} className="comissoes-app tema-proprio h-full min-h-[420px] bg-[var(--bg-main)] text-[var(--text-main)] transition-colors duration-300 flex flex-col overflow-y-auto">
      {toastMessage && (
        <div className="fixed top-5 right-5 z-50 flex items-center gap-2 bg-gradient-red text-white px-4 py-3 rounded-xl shadow-red-lg-glow text-xs font-bold animate-fadeIn">
          <CheckCircle2 className="w-4 h-4" />
          <span>{toastMessage}</span>
        </div>
      )}

      <Header
        activeTab={activeTab as any}
        setActiveTab={setActiveTab as any}
        userSettings={userSettings}
        onOpenAddModal={() => handleOpenAddModal()}
        onOpenSettings={() => setIsSettingsOpen(true)}
        hideAddService={!podeAdicionarServico}
        hideSettings={readOnlyView}
        onLogout={presetColaborador ? undefined : handleLogout}
      />

      <main className="flex-1 w-full mx-auto px-4 sm:px-6 py-6">
        {loadingData ? (
          <div className="animate-skeleton h-40 rounded-2xl" />
        ) : (
          <>
            {activeTab === 'dashboard' && (
              <Dashboard
                userSettings={userSettings}
                stats={summaryStats}
                todayStats={todayStats}
                recentServices={services}
                onOpenAddModal={() => handleOpenAddModal()}
                onGoToTable={() => setActiveTab('table')}
                onGoToDescontos={() => setActiveTab('descontos')}
                onGoToServiceInTable={handleGoToServiceInTable}
                onEditService={handleEditService}
                onGoToPullFromNote={handleGoToPullFromNote}
                weeklyGoal={userSettings.weeklyGoal}
                descontos={descontos}
                colaboradorId={colaborador?.id}
                 utilizaPontoEletronico={colaborador?.utilizaPontoEletronico}
                onlyPullFromNote={colaborador?.modoLancamentoComissao === 'somente_nota'}
                canAdd={podeAdicionarServico}
                canEdit={!readOnlyView}
              />
            )}
            {activeTab === 'weekly' && (
              <WeeklyCalendarView
                services={services}
                onEditService={handleEditService}
                onDeleteService={handleDeleteService}
                onDeleteServices={handleDeleteServices}
                onDeleteDuplicates={handleDeleteDuplicates}
                onOpenAddModalWithDate={(dateISO) => handleOpenAddModal(dateISO)}
                onBatchUpdateServices={handleBatchUpdateServices}
                weeklyGoal={userSettings.weeklyGoal}
                onGoToTrash={() => setActiveTab('servicos')}
                canAdd={podeAdicionarServico}
                canEdit={!readOnlyView}
              />
            )}
            {activeTab === 'table' && (
              <ServiceTable
                services={services}
                baseSalary={userSettings.baseSalary}
                onEditService={handleEditService}
                onDeleteService={handleDeleteService}
                onDeleteDuplicates={handleDeleteDuplicates}
                onOpenAddModal={() => handleOpenAddModal()}
                highlightServiceId={highlightServiceId}
                canEdit={!readOnlyView}
              />
            )}
            {activeTab === 'reports' && (
              <ReportsView services={services} userSettings={userSettings} stats={summaryStats} onGoToServiceInTable={handleGoToServiceInTable} />
            )}
            {activeTab === 'servicos' && <ServicosAgendados onAddItemsToTable={podeAdicionarServico ? handleAddItemsFromNota : undefined} colaboradorId={colaborador.id} readOnly={readOnlyView} />}
            {activeTab === 'descontos' && (
              <DescontosView
                colaboradorId={colaborador.id}
                descontos={descontos}
                isAdmin={isAdmin}
                onChange={setDescontos}
                baseSalary={userSettings.baseSalary}
                services={services}
                modalidadeRemuneracao={colaborador.modalidadeRemuneracao}
                metaPercentual={colaborador.metaPercentual}
                metasValores={userSettings.metasValores}
                metaValorMinimo={userSettings.metaValorMinimo}
                metaValorMaximo={userSettings.metaValorMaximo}
                comissaoPadraoPercentual={userSettings.defaultCommissionRate}
              />
            )}
            {activeTab === 'ponto' && <MeuPontoView colaboradorId={colaborador.id} nome={colaborador.nome} salarioBase={userSettings.baseSalary} canEdit={isAdmin} alteradoPor={user?.name || user?.email} />}
            {activeTab === 'salario' && <MeuSalarioView colaboradorId={colaborador.id} nome={colaborador.nome} salarioBase={userSettings.baseSalary} modalidade={userSettings.modalidadeRemuneracao} comissaoPadraoPercentual={userSettings.defaultCommissionRate} metaPercentual={userSettings.metaPercentual} metasValores={userSettings.metasValores} metaValorMinimo={userSettings.metaValorMinimo} metaValorMaximo={userSettings.metaValorMaximo} utilizaPontoEletronico={colaborador.utilizaPontoEletronico} />}
          </>
        )}
      </main>

      <ServiceModal
        isOpen={isAddModalOpen}
        onClose={() => { setIsAddModalOpen(false); setEditingService(null); setModalInitialDate(undefined); setModalHeaderOverride(undefined); }}
        onSave={handleSaveService}
        onSaveBatch={handleBatchUpdateServices}
        editingService={editingService}
        allServices={services}
        initialDate={modalInitialDate}
        defaultCommissionRate={userSettings.defaultCommissionRate}
        headerOverride={modalHeaderOverride}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        userSettings={userSettings}
        onSaveSettings={handleSaveSettings}
        hideThemeOption
      />
    </div>
  );
}
