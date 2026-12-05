import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  ShoppingBag, 
  Trash2, 
  Percent, 
  User, 
  FileText, 
  CheckCircle2, 
  Search, 
  Plus, 
  RefreshCw, 
  LogOut, 
  DollarSign, 
  Printer, 
  Calendar, 
  Clock, 
  Layers, 
  FileCheck, 
  Package, 
  Users, 
  AlertCircle, 
  ChevronRight,
  Filter,
  Eye,
  Send,
  X,
  CreditCard,
  QrCode,
  Banknote,
  Share2,
  Download,
  Receipt,
  ArrowUpDown,
  Wifi,
  WifiOff,
  CloudUpload,
  Copy,
  Pencil
} from 'lucide-react';
import { supabase } from '../supabase';
import { showAlert, showConfirm } from '../lib/notify';
import { confirmarRetiradaProducao, retirarServicosPuxadosDaNota } from '../comissoes/utils/supabaseStorage';
import { deductMateriasPrimasStock } from '../lib/materiasPrimasStorage';
import { Company, Product, SaleOrder, CartItem, PaymentEntry, AppUser } from '../types';
import { Badge, Button, Input, Modal, GlassCard, ModuleErrorBoundary } from './SharedUI';
import { InventoryModule } from './InventoryModule';
import { useApp } from '../AppContext';
import { renderOrcamentoCanvas, renderOrcamentoSimplesCanvas } from '../lib/orcamentoDoc';
import { downloadCanvasAsPdf, downloadCanvasAsPng } from '../lib/receipt';
import { PixQrImage } from './PixQrImage';
import { buildPixPayload } from '../lib/pix';
import { enviarAvisoPagamentoPix } from '../lib/cobrancaPix';
import { PixPaymentModal } from './PixPaymentModal';
import { EnviarCobrancaModal } from './EnviarCobrancaModal';
import { getCache, setCache, useOnlineStatus, enqueueOp, getQueue, flushOfflineQueue, isNetworkError } from '../lib/offlineSync';
import type { VendaOfflinePayload } from '../lib/offlineSync';
import { fetchAllRows } from '../lib/fetchAllRows';

// Chaves de cache local usadas para carregar o PDV instantaneamente offline
const CACHE_KEYS = {
  products: 'pos_products_cache',
  customers: 'pos_customers_cache',
  sales: 'pos_sales_cache',
  services: 'pos_services_cache',
  orcamentos: 'pos_orcamentos_cache',
  contratos: 'pos_contratos_cache',
} as const;

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ');
}

// Etapas do fluxo de OS anteriores à Produção — enquanto a venda estiver
// em uma delas, o botão de atalho "🏭 Lançar Produção" fica disponível
// no Histórico de Vendas para pular direto para a esteira de produção.
const PRE_PRODUCAO_STATUSES = ['pedido_recebido', 'aguardando_arte', 'arte_em_desenvolvimento', 'aguardando_aprovacao'];

interface POSModuleProps {
  currentCompany: Company | null;
  addPendingOrder?: (order: SaleOrder) => void;
}

export const POSModule = ({ currentCompany, addPendingOrder }: POSModuleProps) => {
  const { 
    user, 
    isRegisterOpen, 
    setIsRegisterOpen, 
    prefilledCustomer, 
    setPrefilledCustomer,
    pendingReceiptOpenId,
    setPendingReceiptOpenId,
    pendingHistoryClientFilter,
    setPendingHistoryClientFilter,
    pendingHistoryProductSearch,
    setPendingHistoryProductSearch,
    pendingReceivablesFilter,
    setPendingReceivablesFilter,
    pendingQuitadasFilter,
    setPendingQuitadasFilter,
    pendingGoToHistorico,
    setPendingGoToHistorico,
    pendingGoToServicos,
    setPendingGoToServicos,
    openWhatsAppChat,
    logoLightUrl,
    logoDarkUrl,
  } = useApp();

  // Navigation & Tabs
  const [activeTab, setActiveTab] = useState<'venda' | 'historico' | 'servicos' | 'orcamentos' | 'contratos' | 'estoque' | 'clientes'>('venda');

  // Handle external triggers from AppContext
  useEffect(() => {
    if (pendingGoToHistorico) {
      setActiveTab('historico');
      setPendingGoToHistorico(false);
    }
    if (pendingGoToServicos) {
      setActiveTab('servicos');
      setPendingGoToServicos(false);
    }
  }, [pendingGoToHistorico, pendingGoToServicos, setPendingGoToHistorico, setPendingGoToServicos]);

  // Cart & POS State
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<{ id?: string; name: string; phone?: string } | null>(null);
  const [saleDiscountValue, setSaleDiscountValue] = useState<number>(0);
  const [saleCreditApplied, setSaleCreditApplied] = useState<number>(0);
  const [orderObservacoes, setOrderObservacoes] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  // Data/hora retroativa da nota (opcional). Vazio = usa o momento atual, como sempre foi.
  const [retroDate, setRetroDate] = useState('');
  const [editingCartItemIndex, setEditingCartItemIndex] = useState<number | null>(null);
  const [editingCartItemData, setEditingCartItemData] = useState<any | null>(null);

  // Modals state
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isSaleDiscountModalOpen, setIsSaleDiscountModalOpen] = useState(false);
  const [isQuickProductModalOpen, setIsQuickProductModalOpen] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [viewingReceiptOrder, setViewingReceiptOrder] = useState<SaleOrder | null>(null);
  const [isNotaObservacoesModalOpen, setIsNotaObservacoesModalOpen] = useState(false);
  const [isSuccessModalOpen, setIsSuccessModalOpen] = useState(false);
  const [lastFinalizedOrder, setLastFinalizedOrder] = useState<SaleOrder | null>(null);
  const [isSettleModalOpen, setIsSettleModalOpen] = useState(false);
  const [settlingOrder, setSettlingOrder] = useState<SaleOrder | null>(null);
  const [settleAmount, setSettleAmount] = useState<number>(0);
  const [settleMethod, setSettleMethod] = useState<'pix' | 'dinheiro' | 'cartao_credito' | 'cartao_debito'>('pix');

  // Dimension Modal (m2 / metro)
  const [dimensionModalProduct, setDimensionModalProduct] = useState<Product | null>(null);
  const [dimWidth, setDimWidth] = useState('');
  const [dimHeight, setDimHeight] = useState('');
  const [dimQuantity, setDimQuantity] = useState(1);

  // Products and Insumos Data — inicia direto do cache local para funcionar offline desde o primeiro render
  const [products, setProducts] = useState<Product[]>(() => getCache(CACHE_KEYS.products, [] as Product[]));
  const [productSearch, setProductSearch] = useState('');
  const [copiedSaleField, setCopiedSaleField] = useState<{ id: string; field: 'cliente' | 'nota' } | null>(null);

  const handleCopyField = (text: string, id: string, field: 'cliente' | 'nota') => {
    navigator.clipboard.writeText(text);
    setCopiedSaleField({ id, field });
    setTimeout(() => setCopiedSaleField(null), 1500);
  };

  // Envio rápido de uma venda para a esteira de Produção (etapa "producao")
  const [lancandoProducaoId, setLancandoProducaoId] = useState<string | null>(null);
  const handleLancarProducao = async (sale: SaleOrder) => {
    if (lancandoProducaoId) return;
    setLancandoProducaoId(sale.id);
    try {
      const { error } = await supabase
        .from('vendas')
        .update({ service_status: 'producao', etapa_servico: 'producao', updated_at: new Date().toISOString() })
        .eq('id', sale.id);
      if (error) throw error;

      const applyLocalUpdate = (list: SaleOrder[]) =>
        list.map(s => (s.id === sale.id ? { ...s, serviceStatus: 'producao' as const } : s));
      setAllSalesHistory(applyLocalUpdate);
    } catch (err) {
      console.error('Erro ao lançar produção:', err);
      showAlert('Não foi possível enviar a venda para produção. Tente novamente.');
    } finally {
      setLancandoProducaoId(null);
    }
  };

  const handleRemoverDaProducao = async (sale: SaleOrder) => {
    if (lancandoProducaoId) return;
    const confirma = await confirmarRetiradaProducao(sale.id, sale.id.slice(-8).toUpperCase());
    if (!confirma) return;
    setLancandoProducaoId(sale.id);
    try {
      const { error } = await supabase
        .from('vendas')
        .update({ service_status: null, updated_at: new Date().toISOString() })
        .eq('id', sale.id);
      if (error) throw error;
      const retirados = await retirarServicosPuxadosDaNota(sale.id);

      const applyLocalUpdate = (list: SaleOrder[]) =>
        list.map(s => (s.id === sale.id ? { ...s, serviceStatus: undefined } : s));
      setAllSalesHistory(applyLocalUpdate);
      showAlert(retirados > 0
        ? `Lançamento desmarcado. ${retirados} ${retirados === 1 ? 'item foi removido' : 'itens foram removidos'} da comissão do funcionário.`
        : 'Lançamento desmarcado com sucesso.');
    } catch (err: any) {
      console.error('Erro ao desmarcar produção:', err);
      showAlert(`Erro ao desmarcar produção: ${err?.message || 'Falha na conexão'}`);
    } finally {
      setLancandoProducaoId(null);
    }
  };

  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncedAt, setSyncedAt] = useState<Date>(() => {
    const cached = getCache<string | null>('pos_last_synced_at', null);
    return cached ? new Date(cached) : new Date();
  });

  // Conexão e fila de sincronização offline
  const isOnline = useOnlineStatus();
  const [pendingSyncCount, setPendingSyncCount] = useState(() => getQueue().length);
  const [isFlushingQueue, setIsFlushingQueue] = useState(false);

  // Customers Data
  const [customers, setCustomers] = useState<any[]>(() => getCache(CACHE_KEYS.customers, [] as any[]));
  const [customerSearch, setCustomerSearch] = useState('');

  // Sales History Data
  const [allSalesHistory, setAllSalesHistory] = useState<SaleOrder[]>(() => getCache(CACHE_KEYS.sales, [] as SaleOrder[]));
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>('all');
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');
  // Carregamento leve: exibe 15 inicialmente, expansível sob demanda
  const [historyDisplayLimit, setHistoryDisplayLimit] = useState(15);

  // Services / OS Data
  const [servicesList, setServicesList] = useState<any[]>(() => getCache(CACHE_KEYS.services, [] as any[]));
  const [serviceStatusFilter, setServiceStatusFilter] = useState('all');

  // Orcamentos & Contratos
  const [orcamentosList, setOrcamentosList] = useState<any[]>(() => getCache(CACHE_KEYS.orcamentos, [] as any[]));
  const [contratosList, setContratosList] = useState<any[]>(() => getCache(CACHE_KEYS.contratos, [] as any[]));

  // Viewing Orcamento on POS
  const [viewingOrcamentoPos, setViewingOrcamentoPos] = useState<any | null>(null);
  const [orcamentoPosViewMode, setOrcamentoPosViewMode] = useState<'detalhado' | 'simples'>('detalhado');

  const formatOrcamentoObj = (o: any) => ({
    id: o.id,
    customerName: o.customer_name || 'Cliente',
    clienteId: o.cliente_id,
    phone: o.phone || o.customer_phone || '',
    cpfCnpj: o.cpf_cnpj || '',
    address: o.address || '',
    responsavel: o.responsavel || '',
    items: o.items || [],
    desconto: Number(o.desconto || 0),
    total: Number(o.total || 0),
    validade: o.validade,
    numero: o.numero || (o.id ? o.id.slice(-6) : '0001'),
    observacoes: o.observacoes || '',
    formaPagamentoTexto: o.forma_pagamento_texto || '',
    prazoProducao: o.prazo_producao || '',
    createdAt: o.created_at || new Date().toISOString(),
  });

  const handlePrintPosOrcamento = async (o: any, mode: 'detalhado' | 'simples' = orcamentoPosViewMode) => {
    try {
      const formatted = formatOrcamentoObj(o);
      const canvas = mode === 'simples'
        ? await renderOrcamentoSimplesCanvas({ orcamento: formatted as any, companyName: currentCompany?.name || 'Rafa Arts Graphics', logoLightUrl, logoDarkUrl })
        : await renderOrcamentoCanvas({ orcamento: formatted as any, companyName: currentCompany?.name || 'Rafa Arts Graphics', logoLightUrl, logoDarkUrl });
      const dataUrl = canvas.toDataURL('image/png');
      const win = window.open('', '_blank');
      if (!win) return;
      win.document.write(`<html><head><title>Orçamento ${formatted.numero} (${mode === 'simples' ? 'Simples' : 'Detalhado'})</title></head><body style="margin:0"><img src="${dataUrl}" style="width:100%" onload="window.print()" /></body></html>`);
      win.document.close();
    } catch (err) {
      console.error('Erro ao imprimir orçamento no PDV:', err);
      showAlert('Não foi possível preparar a impressão.');
    }
  };

  const handleDownloadPosOrcamentoPdf = async (o: any, mode: 'detalhado' | 'simples' = orcamentoPosViewMode) => {
    try {
      const formatted = formatOrcamentoObj(o);
      const canvas = mode === 'simples'
        ? await renderOrcamentoSimplesCanvas({ orcamento: formatted as any, companyName: currentCompany?.name || 'Rafa Arts Graphics', logoLightUrl, logoDarkUrl })
        : await renderOrcamentoCanvas({ orcamento: formatted as any, companyName: currentCompany?.name || 'Rafa Arts Graphics', logoLightUrl, logoDarkUrl });
      await downloadCanvasAsPdf(canvas, `Orcamento_${formatted.numero}_${mode}.pdf`);
    } catch (err) {
      console.error('Erro ao baixar PDF:', err);
      showAlert('Não foi possível gerar o PDF do orçamento.');
    }
  };

  const handleDownloadPosOrcamentoPng = async (o: any, mode: 'detalhado' | 'simples' = orcamentoPosViewMode) => {
    try {
      const formatted = formatOrcamentoObj(o);
      const canvas = mode === 'simples'
        ? await renderOrcamentoSimplesCanvas({ orcamento: formatted as any, companyName: currentCompany?.name || 'Rafa Arts Graphics', logoLightUrl, logoDarkUrl })
        : await renderOrcamentoCanvas({ orcamento: formatted as any, companyName: currentCompany?.name || 'Rafa Arts Graphics', logoLightUrl, logoDarkUrl });
      downloadCanvasAsPng(canvas, `Orcamento_${formatted.numero}_${mode}.png`);
    } catch (err) {
      console.error('Erro ao baixar PNG:', err);
      showAlert('Não foi possível gerar a imagem do orçamento.');
    }
  };

  // Payment Form State
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'dinheiro' | 'cartao_credito' | 'cartao_debito' | 'boleto' | 'cheque'>('pix');
  const [downPayment, setDownPayment] = useState<number | ''>('');
  const [pendingPaymentMethod, setPendingPaymentMethod] = useState<string>('pix');
  const [isSavingSale, setIsSavingSale] = useState(false);
  // Valor do PIX detectado automaticamente: quando preenchido, a venda salva dispara o aviso de pagamento ao cliente (uma vez)
  const avisoPixAutoRef = useRef<number | null>(null);
  // Nota salva com saldo: abre o "Cobrar saldo via PIX" (mensagem com QR ou link de pagamento)
  const [cobrancaOrder, setCobrancaOrder] = useState<SaleOrder | null>(null);
  const [pixConfig, setPixConfig] = useState<{ key: string; keyType?: any; beneficiaryName: string; city: string; bank?: string } | null>(null);

  useEffect(() => {
    if (!isPaymentModalOpen || !currentCompany) return;
    let cancelled = false;
    const companyId = (currentCompany as any).id || 'rafa-arts';
    supabase.from('configuracoes').select('*').eq('company_id', companyId).maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        setPixConfig(data?.pix_key ? {
          key: data.pix_key,
          keyType: data.pix_key_type,
          beneficiaryName: data.beneficiary_name || currentCompany.name || 'Rafa Arts Graphics',
          city: data.city || 'SANTAREM',
          bank: data.pix_bank || ''
        } : null);
      }, () => { if (!cancelled) setPixConfig(null); });
    return () => { cancelled = true; };
  }, [isPaymentModalOpen, currentCompany]);

  // Quick Product Form
  const [quickProductName, setQuickProductName] = useState('');
  const [quickProductPrice, setQuickProductPrice] = useState('');
  const [quickProductUnit, setQuickProductUnit] = useState<'un' | 'm2' | 'metro'>('un');
  const [quickProductCategory, setQuickProductCategory] = useState('');

  // Handle prefilled customer from other modules
  useEffect(() => {
    if (prefilledCustomer) {
      setSelectedCustomer(prefilledCustomer);
      setPrefilledCustomer(null);
    }
  }, [prefilledCustomer, setPrefilledCustomer]);

  // Handle open receipt by ID from other modules
  useEffect(() => {
    if (pendingReceiptOpenId) {
      const order = allSalesHistory.find(s => s.id === pendingReceiptOpenId);
      if (order) {
        setViewingReceiptOrder(order);
        setIsReceiptModalOpen(true);
      }
      setPendingReceiptOpenId(null);
    }
  }, [pendingReceiptOpenId, allSalesHistory, setPendingReceiptOpenId]);

  // Handle client filter from other modules
  useEffect(() => {
    if (pendingHistoryClientFilter) {
      setHistorySearch(pendingHistoryClientFilter.clienteName);
      setActiveTab('historico');
      setPendingHistoryClientFilter(null);
    }
  }, [pendingHistoryClientFilter, setPendingHistoryClientFilter]);

  // Handle product search filter
  useEffect(() => {
    if (pendingHistoryProductSearch) {
      setProductSearch(pendingHistoryProductSearch);
      setActiveTab('venda');
      setPendingHistoryProductSearch(null);
    }
  }, [pendingHistoryProductSearch, setPendingHistoryProductSearch]);

  // Handle receivables filter
  useEffect(() => {
    if (pendingReceivablesFilter) {
      setHistoryStatusFilter('pending');
      setActiveTab('historico');
      setPendingReceivablesFilter(false);
    }
  }, [pendingReceivablesFilter, setPendingReceivablesFilter]);

  // Handle quitadas filter
  useEffect(() => {
    if (pendingQuitadasFilter && pendingQuitadasFilter.active) {
      setHistoryStatusFilter('completed');
      setActiveTab('historico');
      setPendingQuitadasFilter(null);
    }
  }, [pendingQuitadasFilter, setPendingQuitadasFilter]);

  // Ha venda feita offline ainda por enviar (e que o servidor nao recusou)? Enquanto houver, NAO
  // recarrega produtos/clientes do servidor: ele ainda nao sabe dessa venda e reverteria o estoque e o
  // credito que o PDV ja abateu localmente. O envio dispara 'pos-offline-sync-done' e ai recarrega.
  const vendasOfflineAguardando = () => getQueue().some(op => op.type === 'sale' && !op.erro);

  // Load Products
  const loadProducts = async () => {
    if (!isOnline || vendasOfflineAguardando()) return; // já está exibindo o cache local; não tenta rede
    try {
      let query = supabase.from('produtos').select('*').order('name', { ascending: true });
      let { data, error } = await query;
      if (error) {
        // Fallback without order
        const fallback = await supabase.from('produtos').select('*');
        data = fallback.data;
      }
      const mapped = (data || []).map((p: any) => ({
        id: p.id,
        name: p.name || p.nome || 'Produto',
        code: p.code || p.codigo || '',
        price: Number(p.sale_price ?? p.preco ?? p.price ?? 0),
        costPrice: Number(p.cost_price ?? p.preco_custo ?? 0),
        stock: Number(p.current_stock ?? p.estoque ?? p.stock ?? 0),
        unitType: (p.unit === 'm2' || p.unidade === 'm2') ? 'm2' : (p.unit === 'etiqueta' || p.unidade === 'etiqueta') ? 'etiqueta' : (p.unit === 'm' || p.unidade === 'm' || p.unit === 'metro') ? 'metro' : 'unit',
        tipoItem: p.tipo_item || 'produto',
        larguraRolo: p.largura_rolo ? Number(p.largura_rolo) : undefined,
        category: p.category || p.categoria || 'Geral',
        materiasPrimas: p.materias_primas || p.materiasPrimas || []
      }));
      if (mapped.length > 0) {
        setProducts(mapped);
        setCache(CACHE_KEYS.products, mapped);
      }
      const now = new Date();
      setSyncedAt(now);
      setCache('pos_last_synced_at', now.toISOString());
    } catch (err) {
      console.warn('Erro ao carregar produtos (mantendo cache local):', err);
    }
  };

  // Load Customers
  const loadCustomers = async () => {
    if (!isOnline || vendasOfflineAguardando()) return;
    try {
      // Busca em páginas: o Supabase corta cada consulta em 1.000 linhas.
      let { data, error } = await fetchAllRows((from, to) =>
        supabase.from('clientes').select('*').order('full_name', { ascending: true }).order('id').range(from, to)
      );
      if (error) {
        // Fallback without order or filter
        const fallback = await fetchAllRows((from, to) =>
          supabase.from('clientes').select('*').order('id').range(from, to)
        );
        data = fallback.data;
      }
      const mapped = (data || []).map((c: any) => ({
        id: c.id,
        name: c.full_name || c.nome || c.name || 'Cliente',
        phone: c.phone || c.telefone || '',
        email: c.email || '',
        cpf_cnpj: c.cpf_cnpj || '',
        saldo_credito: Number(c.saldo_credito) || 0
      }));
      if (mapped.length > 0) {
        setCustomers(mapped);
        setCache(CACHE_KEYS.customers, mapped);
      }
    } catch (err) {
      console.warn('Erro ao carregar clientes (mantendo cache local):', err);
    }
  };

  // Load Sales History
  const loadSalesHistory = async () => {
    if (!isOnline) return;
    try {
      const { data, error } = await supabase.from('vendas').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      const mapped = (data || []).map((v: any) => ({
        id: v.id,
        companyId: v.company_id || 'rafa-arts',
        customerId: v.cliente_id || v.customer_id,
        customerName: v.customer_name || 'Cliente de Balcão',
        customerPhone: v.customer_phone || '',
        items: v.items || [],
        total: Number(v.total) || 0,
        discountValue: Number(v.discount_value) || 0,
        downPayment: Number(v.down_payment) || 0,
        receivedValue: Number(v.received_value) || 0,
        paymentMethod: v.payment_method || 'pix',
        payments: v.payments || [],
        status: v.status || 'completed',
        serviceStatus: v.service_status || undefined,
        scheduledFor: v.scheduled_for,
        observacoes: v.observacoes,
        createdAt: v.created_at,
        updatedAt: v.updated_at,
        // vendas ainda não confirmadas no servidor (feitas offline) continuam marcadas até o próximo fetch bem-sucedido
        _pendingSync: false
      }));
      // Preserva no topo as vendas feitas offline que ainda não foram enviadas
      const stillPending = allSalesHistory.filter((s: any) => s._pendingSync && !mapped.some((m: any) => m.id === s.id));
      const merged = [...stillPending, ...mapped];
      setAllSalesHistory(merged);
      setCache(CACHE_KEYS.sales, merged);
    } catch (err) {
      console.warn('Erro ao carregar histórico de vendas (mantendo cache local):', err);
    }
  };

  // Load Services (OS)
  const loadServices = async () => {
    if (!isOnline) return;
    try {
      // First try comissoes_servicos (commissioned/scheduled services table)
      const { data: comissoesData, error: comissoesError } = await supabase
        .from('comissoes_servicos')
        .select('*')
        .is('deleted_at', null)
        .order('data', { ascending: false });

      if (!comissoesError && comissoesData && comissoesData.length > 0) {
        const mapped = comissoesData.map((s: any) => ({
          id: s.id,
          title: s.servico_nome || 'Serviço',
          service_name: s.servico_nome || 'Serviço',
          customer_name: s.cliente_nome || 'Cliente Balcão',
          status: s.status || 'pedido_recebido',
          value: Number(s.valor_servico) || 0,
          created_at: s.data || s.created_at
        }));
        setServicesList(mapped);
        setCache(CACHE_KEYS.services, mapped);
        return;
      }

      // Fallback to vendas - apenas notas explicitamente lançadas para produção
      const { data: vendasData } = await supabase
        .from('vendas')
        .select('*')
        .is('deleted_at', null)
        .not('service_status', 'is', null)
        .neq('service_status', 'produto_entregue')
        .order('created_at', { ascending: false });

      if (vendasData) {
        const mapped = vendasData
          .filter((v: any) => Boolean(v.service_status && v.service_status.trim() !== '') && v.service_status !== 'produto_entregue')
          .map((v: any) => ({
            id: v.id,
            title: v.items?.[0]?.name ? `${v.items[0].name}${v.items.length > 1 ? ` (+${v.items.length - 1})` : ''}` : 'Ordem de Serviço',
            service_name: v.items?.[0]?.name || 'Serviço',
            customer_name: v.customer_name || 'Cliente Balcão',
            status: v.service_status,
            value: Number(v.total) || 0,
            created_at: v.created_at
          }));
        setServicesList(mapped);
        setCache(CACHE_KEYS.services, mapped);
      }
    } catch (err) {
      console.warn('Erro ao carregar serviços (mantendo cache local):', err);
    }
  };

  // Load Orcamentos
  const loadOrcamentos = async () => {
    if (!isOnline) return;
    try {
      const { data, error } = await supabase.from('orcamentos').select('*').order('created_at', { ascending: false });
      if (error) return;
      setOrcamentosList(data || []);
      setCache(CACHE_KEYS.orcamentos, data || []);
    } catch {
      // mantém cache local
    }
  };

  // Load Contratos
  const loadContratos = async () => {
    if (!isOnline) return;
    try {
      const { data, error } = await supabase.from('contratos').select('*').order('created_at', { ascending: false });
      if (error) return;
      setContratosList(data || []);
      setCache(CACHE_KEYS.contratos, data || []);
    } catch {
      // mantém cache local
    }
  };

  useEffect(() => {
    loadProducts();
    loadCustomers();
    loadSalesHistory();
    loadServices();
    loadOrcamentos();
    loadContratos();

    const channel = supabase
      .channel('pos-realtime-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vendas' }, loadSalesHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'produtos' }, loadProducts)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clientes' }, loadCustomers)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'comissoes_servicos' }, loadServices)
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Depois que as vendas offline sao ENVIADAS, recarrega do servidor (venda ja la, estoque ja baixado).
  // Ref atualizada a cada render: o listener abaixo e registrado uma vez e nao pode usar `isOnline` velho.
  const recarregarAposEnvioRef = useRef<() => void>(() => {});
  recarregarAposEnvioRef.current = () => {
    setPendingSyncCount(getQueue().length);
    loadProducts();
    loadCustomers();
    loadSalesHistory();
  };
  useEffect(() => {
    const aoEnviar = () => recarregarAposEnvioRef.current();
    window.addEventListener('pos-offline-sync-done', aoEnviar);
    return () => window.removeEventListener('pos-offline-sync-done', aoEnviar);
  }, []);

  const handleManualSync = async () => {
    setIsSyncing(true);
    await Promise.all([loadProducts(), loadCustomers(), loadSalesHistory(), loadServices(), loadOrcamentos(), loadContratos()]);
    setIsSyncing(false);
  };

  // Total Calculations
  const cartSubtotal = useMemo(() => {
    return cart.reduce((acc, item) => {
      const itemPrice = item.area ? item.price * item.area * item.quantity : item.price * item.quantity;
      return acc + itemPrice - (item.discountValue || 0);
    }, 0);
  }, [cart]);

  const total = useMemo(() => {
    return Math.max(0, cartSubtotal - saleDiscountValue - saleCreditApplied);
  }, [cartSubtotal, saleDiscountValue, saleCreditApplied]);

  // Reaproveita a medida já salva no item quando o usuário abre a edição.
  const parseSavedDimensions = (item: any, product: Product) => {
    const raw = String(item?.dimensions || '').trim();
    const numbers = raw.match(/[0-9]+(?:[.,][0-9]+)?/g) || [];
    const areaFallback = Number(item?.area) || 0;

    if (product.unitType === 'metro') {
      return {
        width: numbers[0] || (areaFallback > 0 ? String(areaFallback).replace('.', ',') : ''),
        height: ''
      };
    }

    return {
      width: numbers[0] || '',
      height: numbers[1] || ''
    };
  };

  // Reidrata a medida salva sempre que o modal de edição é aberto.
  // Isso evita que uma atualização de estado/renderização deixe os campos vazios.
  useEffect(() => {
    if (editingCartItemIndex === null || !editingCartItemData || !dimensionModalProduct) return;
    const savedDimensions = parseSavedDimensions(editingCartItemData, dimensionModalProduct);
    setDimWidth(savedDimensions.width);
    setDimHeight(savedDimensions.height);
  }, [editingCartItemIndex, editingCartItemData, dimensionModalProduct]);

  // Cart Handlers
  const handleAddProductToCart = (product: Product) => {
    if (product.unitType === 'm2' || product.unitType === 'metro') {
      setDimensionModalProduct(product);
      setDimWidth('');
      setDimHeight('');
      setDimQuantity(1);
      return;
    }

    const itemConsumo = (product.materiasPrimas && product.materiasPrimas.length > 0)
      ? product.materiasPrimas.map((mp: any) => ({
          materiaPrimaId: mp.materiaPrimaId,
          name: mp.name,
          unit: mp.unit,
          quantity: Number((mp.quantity * 1).toFixed(4)),
          costPrice: mp.costPrice || 0,
          totalCost: Number(((mp.quantity * 1) * (mp.costPrice || 0)).toFixed(2))
        }))
      : undefined;

    setCart(prev => {
      const existing = prev.find(item => item.productId === product.id && !item.dimensions);
      if (existing) {
        const nextQty = existing.quantity + 1;
        const nextConsumo = (product.materiasPrimas && product.materiasPrimas.length > 0)
          ? product.materiasPrimas.map((mp: any) => ({
              materiaPrimaId: mp.materiaPrimaId,
              name: mp.name,
              unit: mp.unit,
              quantity: Number((mp.quantity * nextQty).toFixed(4)),
              costPrice: mp.costPrice || 0,
              totalCost: Number(((mp.quantity * nextQty) * (mp.costPrice || 0)).toFixed(2))
            }))
          : undefined;

        return prev.map(item =>
          item === existing ? { ...item, quantity: nextQty, materiasPrimasConsumidas: nextConsumo } : item
        );
      }
      return [
        ...prev,
        {
          productId: product.id,
          name: product.name,
          price: product.price,
          quantity: 1,
          category: product.category,
          materiasPrimasConsumidas: itemConsumo
        }
      ];
    });
  };

  const handleConfirmDimensionItem = () => {
    if (!dimensionModalProduct) return;
    const w = parseFloat(dimWidth.replace(',', '.')) || 0;
    const h = dimensionModalProduct.unitType === 'm2' ? (parseFloat(dimHeight.replace(',', '.')) || 0) : 1;
    const q = dimQuantity || 1;

    if (w <= 0 || (dimensionModalProduct.unitType === 'm2' && h <= 0)) {
      showAlert('Informe as medidas válidas.');
      return;
    }

    const area = dimensionModalProduct.unitType === 'm2' ? w * h : w;
    const dimText = dimensionModalProduct.unitType === 'm2' ? `${w.toFixed(2)}m x ${h.toFixed(2)}m (${area.toFixed(2)}m²)` : `${w.toFixed(2)}m linear`;
    const multiplier = (area && area > 0) ? area * q : q;

    const itemConsumo = (dimensionModalProduct.materiasPrimas && dimensionModalProduct.materiasPrimas.length > 0)
      ? dimensionModalProduct.materiasPrimas.map((mp: any) => ({
          materiaPrimaId: mp.materiaPrimaId,
          name: mp.name,
          unit: mp.unit,
          quantity: Number((mp.quantity * multiplier).toFixed(4)),
          costPrice: mp.costPrice || 0,
          totalCost: Number(((mp.quantity * multiplier) * (mp.costPrice || 0)).toFixed(2))
        }))
      : undefined;

    if (editingCartItemIndex !== null) {
      setCart(prev => prev.map((item, idx) => idx === editingCartItemIndex ? {
        ...item,
        productId: dimensionModalProduct.id,
        name: dimensionModalProduct.name,
        price: dimensionModalProduct.price,
        quantity: q,
        area,
        consumoEstoque: area,
        dimensions: dimText,
        category: dimensionModalProduct.category,
        materiasPrimasConsumidas: itemConsumo
      } : item));
      setEditingCartItemIndex(null);
      setEditingCartItemData(null);
    } else {
      setCart(prev => [
        ...prev,
        {
          productId: dimensionModalProduct.id,
          name: dimensionModalProduct.name,
          price: dimensionModalProduct.price,
          quantity: q,
          area: area,
          consumoEstoque: area,
          dimensions: dimText,
          category: dimensionModalProduct.category,
          materiasPrimasConsumidas: itemConsumo
        }
      ]);
    }

    setDimensionModalProduct(null);
  };

  const updateCartItemQuantity = (index: number, newQty: number) => {
    if (newQty <= 0) {
      removeFromCart(index);
      return;
    }
    setCart(prev => prev.map((item, idx) => {
      if (idx !== index) return item;
      const prod = products.find(p => p.id === item.productId);
      let nextConsumo = item.materiasPrimasConsumidas;
      if (prod && prod.materiasPrimas && prod.materiasPrimas.length > 0) {
        const multiplier = (item.area && item.area > 0) ? item.area * newQty : newQty;
        nextConsumo = prod.materiasPrimas.map((mp: any) => ({
          materiaPrimaId: mp.materiaPrimaId,
          name: mp.name,
          unit: mp.unit,
          quantity: Number((mp.quantity * multiplier).toFixed(4)),
          costPrice: mp.costPrice || 0,
          totalCost: Number(((mp.quantity * multiplier) * (mp.costPrice || 0)).toFixed(2))
        }));
      }
      return { ...item, quantity: newQty, materiasPrimasConsumidas: nextConsumo };
    }));
  };

  const removeFromCart = (index: number) => {
    setCart(prev => prev.filter((_, idx) => idx !== index));
  };

  const clearCart = () => {
    setCart([]);
    setSelectedCustomer(null);
    setSaleDiscountValue(0);
    setSaleCreditApplied(0);
    setOrderObservacoes('');
    setScheduledFor('');
    setRetroDate('');
    setDownPayment('');
  };

  // Quick Product Save
  const handleSaveQuickProduct = async () => {
    if (!quickProductName.trim()) {
      showAlert('Nome do produto é obrigatório.');
      return;
    }
    const price = parseFloat(quickProductPrice.replace(',', '.')) || 0;
    try {
      const payload: any = {
        nome: quickProductName.trim(),
        preco: price,
        unidade: quickProductUnit,
        categoria: quickProductCategory.trim() || 'Geral',
        estoque: 100,
        company_id: currentCompany?.id || null,
        created_at: new Date().toISOString()
      };

      const { data, error } = await supabase.from('produtos').insert([payload]).select().single();

      if (error) {
        // Fallback with english columns
        const fallback = await supabase.from('produtos').insert([{
          name: quickProductName.trim(),
          sale_price: price,
          unit: quickProductUnit,
          category: quickProductCategory.trim() || 'Geral',
          current_stock: 100,
          is_active: true
        }]).select().single();

        if (fallback.error) throw fallback.error;
        if (fallback.data) {
          await loadProducts();
          handleAddProductToCart({
            id: fallback.data.id,
            name: fallback.data.name || quickProductName.trim(),
            price: Number(fallback.data.sale_price) || price,
            stock: 100,
            unitType: quickProductUnit === 'm2' ? 'm2' : quickProductUnit === 'metro' ? 'metro' : 'unit',
            tipoItem: 'produto'
          });
        }
      } else if (data) {
        await loadProducts();
        handleAddProductToCart({
          id: data.id,
          name: data.nome || quickProductName.trim(),
          price: Number(data.preco) || price,
          stock: Number(data.estoque) || 100,
          unitType: data.unidade === 'm2' ? 'm2' : data.unidade === 'metro' ? 'metro' : 'unit',
          tipoItem: 'produto'
        });
      }
      setIsQuickProductModalOpen(false);
      setQuickProductName('');
      setQuickProductPrice('');
      showAlert('Produto cadastrado com sucesso!');
    } catch (err: any) {
      console.warn(err);
      showAlert(`Não foi possível salvar produto: ${err?.message || 'erro'}`);
    }
  };

  // Finalize Sale
  const handleFinalizeSale = async () => {
    if (isSavingSale) return;
    if (cart.length === 0) {
      showAlert('O carrinho está vazio.');
      return;
    }

    // Data retroativa da nota (opcional): precisa ser valida e nao pode estar no futuro.
    let dataNotaIso = new Date().toISOString();
    if (retroDate) {
      const retro = new Date(retroDate);
      if (isNaN(retro.getTime())) {
        showAlert('Data da nota inválida.');
        return;
      }
      if (retro.getTime() > Date.now()) {
        showAlert('A data da nota não pode ser no futuro.');
        return;
      }
      dataNotaIso = retro.toISOString();
    }

    const finalDownPayment = downPayment === '' ? total : Number(downPayment);
    const isPending = finalDownPayment < total;
    const remaining = Math.max(0, total - finalDownPayment);

    setIsSavingSale(true);
    try {
      const saleId = `venda_${Date.now()}`;

      // Consolidate raw materials consumption for this sale
      const totalConsumoMateriasPrimas: Record<string, { materiaPrimaId?: string; name: string; unit: string; quantity: number; costPrice: number; totalCost: number }> = {};
      cart.forEach(item => {
        if (item.materiasPrimasConsumidas && Array.isArray(item.materiasPrimasConsumidas)) {
          item.materiasPrimasConsumidas.forEach((mp: any) => {
            const key = mp.materiaPrimaId || mp.id || mp.name || 'Insumo';
            if (!totalConsumoMateriasPrimas[key]) {
              totalConsumoMateriasPrimas[key] = {
                materiaPrimaId: mp.materiaPrimaId || mp.id,
                name: mp.name,
                unit: mp.unit,
                quantity: 0,
                costPrice: mp.costPrice || 0,
                totalCost: 0
              };
            }
            totalConsumoMateriasPrimas[key].quantity += (mp.quantity || 0);
            totalConsumoMateriasPrimas[key].totalCost += (mp.totalCost || ((mp.quantity || 0) * (mp.costPrice || 0)));
          });
        }
      });
      const consumoMateriasPrimas = Object.values(totalConsumoMateriasPrimas);

      const payload: any = {
        id: saleId,
        company_id: currentCompany?.id || 'rafa-arts',
        cliente_id: selectedCustomer?.id || null,
        customer_name: selectedCustomer?.name || 'Cliente de Balcão',
        customer_phone: selectedCustomer?.phone || null,
        seller_name: user?.name || null,
        items: cart,
        total: total,
        discount_value: saleDiscountValue || 0,
        down_payment: finalDownPayment,
        received_value: finalDownPayment,
        payment_method: paymentMethod,
        pending_payment_method: isPending ? pendingPaymentMethod : null,
        status: isPending ? 'pending' : 'completed',
        // O status visual do pedido fica separado do lançamento para produção.
        // Toda nova venda nasce fora da lista de Serviços; só o botão "Lançar Produção" preenche service_status.
        service_status: null,
        etapa_servico: 'pedido_recebido',
        scheduled_for: scheduledFor ? new Date(scheduledFor).toISOString() : null,
        observacoes: orderObservacoes || null,
        consumo_materias_primas: consumoMateriasPrimas.length > 0 ? consumoMateriasPrimas : null,
        payments: finalDownPayment > 0 ? [{
          method: paymentMethod,
          value: finalDownPayment,
          date: dataNotaIso
        }] : []
      };
      // So envia created_at quando a data foi escolhida; senao o banco grava o momento atual como antes.
      if (retroDate) payload.created_at = dataNotaIso;

      // Deduct raw materials (matérias-primas) stock if present in items or product recipes
      const allMateriasPrimasToDeduct: {
        materiaPrimaId?: string;
        name?: string;
        quantity: number;
        orderId?: string;
        customerName?: string;
        productName?: string;
        observacao?: string;
      }[] = [];
      if (consumoMateriasPrimas.length > 0) {
        consumoMateriasPrimas.forEach((mp: any) => {
          allMateriasPrimasToDeduct.push({
            materiaPrimaId: mp.materiaPrimaId || mp.id,
            name: mp.name,
            quantity: mp.quantity,
            orderId: saleId,
            customerName: selectedCustomer?.name || 'Cliente de Balcão',
            productName: mp.name,
            observacao: `Venda #${saleId.slice(-8).toUpperCase()} - ${mp.name} (${selectedCustomer?.name || 'Cliente de Balcão'})`
          });
        });
      }

      for (const item of cart) {
        if (item.productId && item.productId !== 'manual') {
          const prod = products.find(p => p.id === item.productId);
          const rawMaterials = prod?.materiasPrimas || (prod as any)?.materias_primas;
          if (Array.isArray(rawMaterials) && rawMaterials.length > 0 && (!item.materiasPrimasConsumidas || item.materiasPrimasConsumidas.length === 0)) {
            const qtdBaixa = item.consumoEstoque !== undefined
              ? item.consumoEstoque * (item.quantity || 1)
              : (item.area ? item.area * item.quantity : item.quantity);
            rawMaterials.forEach((mp: any) => {
              const mpQty = Number(mp.quantity) || 1;
              const consumed = Number((mpQty * qtdBaixa).toFixed(4));
              if (consumed > 0) {
                allMateriasPrimasToDeduct.push({
                  materiaPrimaId: mp.materiaPrimaId || mp.id,
                  name: mp.name,
                  quantity: consumed,
                  orderId: saleId,
                  customerName: selectedCustomer?.name || 'Cliente de Balcão',
                  productName: item.name,
                  observacao: `Venda #${saleId.slice(-8).toUpperCase()} - ${item.name} (${selectedCustomer?.name || 'Cliente de Balcão'})`
                });
              }
            });
          }
        }
      }

      const finalizedOrder: SaleOrder = {
        id: saleId,
        companyId: currentCompany?.id || 'rafa-arts',
        customerId: selectedCustomer?.id,
        customerName: selectedCustomer?.name || 'Cliente de Balcão',
        customerPhone: selectedCustomer?.phone,
        items: [...cart],
        total,
        discountValue: saleDiscountValue || undefined,
        downPayment: finalDownPayment,
        receivedValue: finalDownPayment,
        paymentMethod,
        payments: payload.payments,
        status: isPending ? 'pending' : 'completed',
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : undefined,
        observacoes: orderObservacoes || undefined,
        createdAt: dataNotaIso,
        sellerName: user?.name || undefined,
      };

      // Sem internet (ou a gravacao falhou por REDE): a venda nao pode ser barrada nem perdida. Vai para
      // a fila do aparelho e o fluxo segue normal (comprovante, tela de sucesso). Erro de dado/permissao
      // NAO entra aqui: continua sendo mostrado, como antes.
      let salvarOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!salvarOffline) {
        let insertRes: any;
        try {
          insertRes = await supabase.from('vendas').insert(payload).select().single();
          if (insertRes.error && insertRes.error.message?.includes('consumo_materias_primas')) {
            const { consumo_materias_primas, ...restPayload } = payload;
            insertRes = await supabase.from('vendas').insert(restPayload).select().single();
          }
        } catch (netErr) {
          insertRes = { error: netErr };
        }
        if (insertRes.error) {
          if (isNetworkError(insertRes.error)) salvarOffline = true;
          else throw insertRes.error;
        }
      }

      if (salvarOffline) {
        // Baixas RELATIVAS (quanto sai), somadas por produto -- nunca o "novo estoque" calculado do
        // cache local, que pode estar velho e sobrescreveria vendas de outro aparelho.
        const baixasEstoque: { productId: string; quantidade: number }[] = [];
        for (const item of cart) {
          if (!item.productId || item.productId === 'manual') continue;
          const prod = products.find(p => p.id === item.productId);
          if (!prod || prod.stock === undefined) continue;
          const consumido = item.consumoEstoque !== undefined
            ? item.consumoEstoque * (item.quantity || 1)
            : (item.area ? item.area * item.quantity : item.quantity);
          const existente = baixasEstoque.find(b => b.productId === item.productId);
          if (existente) existente.quantidade += consumido;
          else baixasEstoque.push({ productId: item.productId, quantidade: consumido });
        }
        const creditoCliente = selectedCustomer?.id && saleCreditApplied > 0
          ? { clienteId: selectedCustomer.id, valorAplicado: saleCreditApplied }
          : undefined;

        // UMA operacao com a venda inteira: linha de `vendas` + baixa de estoque + credito + matérias-primas.
        // (A baixa de matéria-prima so e aplicada na sincronizacao: chama-la agora decrementaria o cache
        // local e, ao sincronizar, decrementaria de novo.)
        const dadosVenda: VendaOfflinePayload = {
          venda: payload,
          creditoCliente,
          baixasEstoque,
          baixasMateriasPrimas: allMateriasPrimasToDeduct,
        };
        const operacao = enqueueOp({
          type: 'sale',
          table: 'vendas',
          payload: dadosVenda as unknown as Record<string, any>,
          description: `Venda offline #${saleId.slice(-8).toUpperCase()} - ${payload.customer_name} (R$ ${Number(total).toFixed(2)})`,
        });
        // O cache local engole erro de espaco (localStorage cheio): confere que a venda realmente ficou
        // gravada ANTES de limpar o carrinho. Se nao ficou, o erro aparece e o carrinho continua la.
        if (!getQueue().some(op => op.id === operacao.id)) {
          throw new Error('sem espaço para guardar a venda neste aparelho. Conecte-se à internet para finalizar.');
        }
        setPendingSyncCount(getQueue().length);

        // Reflete a venda no PDV enquanto estiver offline: estoque dos produtos, credito do cliente e historico.
        if (baixasEstoque.length > 0) {
          const produtosAtualizados = products.map(p => {
            const baixa = baixasEstoque.find(b => b.productId === p.id);
            return baixa && p.stock !== undefined ? { ...p, stock: Math.max(0, p.stock - baixa.quantidade) } : p;
          });
          setProducts(produtosAtualizados);
          setCache(CACHE_KEYS.products, produtosAtualizados);
        }
        if (creditoCliente) {
          const clientesAtualizados = customers.map(c =>
            c.id === creditoCliente.clienteId
              ? { ...c, saldo_credito: Math.max(0, (c.saldo_credito || 0) - creditoCliente.valorAplicado) }
              : c
          );
          setCustomers(clientesAtualizados);
          setCache(CACHE_KEYS.customers, clientesAtualizados);
        }
        const pedidoOffline: SaleOrder = { ...finalizedOrder, _pendingSync: true };
        const historicoAtualizado = [pedidoOffline, ...allSalesHistory];
        setAllSalesHistory(historicoAtualizado);
        setCache(CACHE_KEYS.sales, historicoAtualizado); // sobrevive a recarregar a pagina offline

        if (finalDownPayment > 0) {
          try {
            const audio = new Audio('/sounds/sale-complete.mp3');
            audio.play().catch(() => {});
          } catch (e) {}
        }
        setLastFinalizedOrder(pedidoOffline);
        if (addPendingOrder && isPending) addPendingOrder(finalizedOrder);
        clearCart();
        setIsPaymentModalOpen(false);
        setIsSuccessModalOpen(true);
        return; // o `finally` abaixo ainda libera o botao de salvar
      }

      // Update customer credit if applied
      if (selectedCustomer?.id && saleCreditApplied > 0) {
        const cust = customers.find(c => c.id === selectedCustomer.id);
        if (cust) {
          const newCredit = Math.max(0, (cust.saldo_credito || 0) - saleCreditApplied);
          await supabase.from('clientes').update({ saldo_credito: newCredit }).eq('id', selectedCustomer.id);
        }
      }

      // Deduct stock for inventory products
      for (const item of cart) {
        if (item.productId && item.productId !== 'manual') {
          const prod = products.find(p => p.id === item.productId);
          if (prod && prod.stock !== undefined) {
            const consumed = item.consumoEstoque !== undefined
              ? item.consumoEstoque * (item.quantity || 1)
              : (item.area ? item.area * item.quantity : item.quantity);
            const newStock = Math.max(0, prod.stock - consumed);
            try {
              const { error: stockErr } = await supabase.from('produtos').update({ estoque: newStock }).eq('id', item.productId);
              if (stockErr) {
                await supabase.from('produtos').update({ current_stock: newStock }).eq('id', item.productId);
              }
            } catch {
              // Ignore stock update error if column differs
            }
          }
        }
      }

      if (allMateriasPrimasToDeduct.length > 0) {
        await deductMateriasPrimasStock(allMateriasPrimasToDeduct, currentCompany?.id);
      }

      if (finalDownPayment > 0) {
        try {
          const audio = new Audio('/sounds/sale-complete.mp3');
          audio.play().catch(() => {});
        } catch (e) {}
      }

      setLastFinalizedOrder(finalizedOrder);
      if (addPendingOrder && isPending) {
        addPendingOrder(finalizedOrder);
      }
      if (avisoPixAutoRef.current != null) {
        const valorPixAuto = avisoPixAutoRef.current;
        avisoPixAutoRef.current = null;
        enviarAvisoPagamentoPix({
          phone: finalizedOrder.customerPhone,
          customerName: finalizedOrder.customerName,
          valor: valorPixAuto,
          itens: finalizedOrder.items,
          orderId: finalizedOrder.id,
          restante: Math.max(0, total - finalDownPayment),
          total,
          pagamentos: finalizedOrder.payments,
          pago: finalDownPayment,
        }).catch(() => {});
      }

      // Optimistically update local history immediately
      setAllSalesHistory(prev => [finalizedOrder, ...prev]);

      clearCart();
      setIsPaymentModalOpen(false);
      setIsSuccessModalOpen(true);

      // Reload in background without blocking the UI
      loadSalesHistory().catch(() => {});
      loadProducts().catch(() => {});
    } catch (err: any) {
      console.error('Erro ao finalizar venda:', err);
      showAlert(`Erro ao salvar venda: ${err?.message || 'erro desconhecido'}`);
    } finally {
      avisoPixAutoRef.current = null;
      setIsSavingSale(false);
    }
  };

  // Settle Debt
  const handleSettleDebt = async () => {
    if (!settlingOrder) return;
    const currentPaid = settlingOrder.downPayment || settlingOrder.receivedValue || 0;
    const newPaid = currentPaid + settleAmount;
    const newRemaining = Math.max(0, settlingOrder.total - newPaid);
    const newStatus = newRemaining <= 0 ? 'completed' : 'pending';

    const newPaymentEntry: PaymentEntry = {
      method: settleMethod,
      value: settleAmount,
      date: new Date().toISOString()
    };

    const existingPayments = settlingOrder.payments || [];
    const updatedPayments = [...existingPayments, newPaymentEntry];

    try {
      const nowIso = new Date().toISOString();
      const updatePayload: any = {
        down_payment: newPaid,
        received_value: newPaid,
        status: newStatus,
        payments: updatedPayments,
        updated_at: nowIso
      };
      if (newStatus === 'completed') {
        updatePayload.settled_at = nowIso;
        updatePayload.settled_payment_method = settleMethod;
      }
      const { error } = await supabase.from('vendas').update(updatePayload).eq('id', settlingOrder.id);

      if (error) throw error;

      showAlert('Pagamento registrado com sucesso!');
      setIsSettleModalOpen(false);
      setSettlingOrder(null);
      await loadSalesHistory();
    } catch (err: any) {
      console.error(err);
      showAlert(`Não foi possível salvar quitação: ${err?.message || 'erro'}`);
    }
  };

  // Filtered Products
  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      const matchesSearch = !productSearch || 
        p.name.toLowerCase().includes(productSearch.toLowerCase()) || 
        (p.code && p.code.toLowerCase().includes(productSearch.toLowerCase()));
      const matchesCat = selectedCategory === 'all' || p.category === selectedCategory;
      return matchesSearch && matchesCat;
    });
  }, [products, productSearch, selectedCategory]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => { if (p.category) set.add(p.category); });
    return Array.from(set);
  }, [products]);

  // Filtered Sales History
  const filteredSalesHistory = useMemo(() => {
    return allSalesHistory.filter(s => {
      const matchesSearch = !historySearch || 
        s.customerName?.toLowerCase().includes(historySearch.toLowerCase()) ||
        s.id.toLowerCase().includes(historySearch.toLowerCase());
      const matchesStatus = historyStatusFilter === 'all' || s.status === historyStatusFilter;
      
      let matchesDate = true;
      const saleDates = [
        new Date(s.createdAt),
        ...(s.settledAt ? [new Date(s.settledAt)] : []),
        ...(s.payments || []).map(p => new Date(p.date))
      ].filter(d => !isNaN(d.getTime()));

      if (historyDateFrom) {
        const from = new Date(historyDateFrom);
        matchesDate = matchesDate && saleDates.some(d => d >= from);
      }
      if (historyDateTo) {
        const end = new Date(historyDateTo);
        end.setHours(23, 59, 59, 999);
        matchesDate = matchesDate && saleDates.some(d => d <= end);
      }
      return matchesSearch && matchesStatus && matchesDate;
    });
  }, [allSalesHistory, historySearch, historyStatusFilter, historyDateFrom, historyDateTo]);

  // Carregamento ultraleve sob demanda: renderiza apenas os primeiros N itens (15 padrão)
  const visibleSalesHistory = useMemo(() => {
    if (historySearch.trim().length >= 2) {
      return filteredSalesHistory.slice(0, Math.max(historyDisplayLimit, 50));
    }
    return filteredSalesHistory.slice(0, historyDisplayLimit);
  }, [filteredSalesHistory, historyDisplayLimit, historySearch]);

  return (
    <div className="h-full min-h-[500px] flex flex-col bg-slate-900/60 rounded-2xl shadow-2xl border border-white/10 overflow-hidden">
      {/* Top Header Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-3 sm:px-4 sm:py-3 bg-white/5 border-b border-white/10 shrink-0">
        <div className="flex items-center gap-1.5 overflow-x-auto custom-scrollbar">
          {[
            { id: 'venda', label: 'Terminal PDV', icon: ShoppingBag },
            { id: 'historico', label: 'Histórico de Vendas', icon: Clock },
            { id: 'servicos', label: 'Serviços & O.S.', icon: Layers },
            { id: 'orcamentos', label: 'Orçamentos', icon: FileText },
            { id: 'contratos', label: 'Contratos', icon: FileCheck },
            { id: 'estoque', label: 'Estoque', icon: Package },
            { id: 'clientes', label: 'Clientes', icon: Users },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={cn(
                "flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap cursor-pointer active:scale-95",
                activeTab === tab.id
                  ? "bg-primary-500/20 text-primary-300 border border-primary-500/40 shadow-xs"
                  : "text-white/60 hover:bg-white/5 hover:text-white border border-transparent"
              )}
            >
              <tab.icon size={15} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleManualSync}
            disabled={isSyncing}
            title={syncedAt ? `Última sincronização: ${syncedAt.toLocaleTimeString('pt-BR')}` : 'Sincronizar'}
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white/70 hover:text-white border border-white/10 transition-all"
          >
            <RefreshCw size={15} className={cn(isSyncing && "animate-spin text-primary-400")} />
          </button>
          <button
            onClick={() => setIsRegisterOpen(!isRegisterOpen)}
            className={cn(
              "px-3 py-1.5 rounded-xl text-xs font-black uppercase tracking-wider border transition-all flex items-center gap-1.5",
              isRegisterOpen
                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                : "bg-rose-500/20 text-rose-300 border-rose-500/30"
            )}
          >
            <span className={cn("w-2 h-2 rounded-full", isRegisterOpen ? "bg-emerald-400 animate-pulse" : "bg-rose-400")} />
            <span>{isRegisterOpen ? 'Caixa Aberto' : 'Caixa Fechado'}</span>
          </button>
        </div>
      </div>

      {/* Tab: Terminal PDV */}
      {activeTab === 'venda' && (
        <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-hidden">
          {/* Esquerda: Carrinho e Checkout */}
          <div className="lg:w-[420px] xl:w-[460px] bg-[#fef9c3] flex flex-col p-3 sm:p-4 border-r border-slate-900/10 justify-between shrink-0 overflow-hidden">
            {/* Top Info Bar */}
            <div className="flex items-center justify-between pb-2 border-b border-slate-900/10 shrink-0">
              <div className="flex items-center gap-1.5">
                <ShoppingBag size={16} className="text-slate-900" />
                <span className="text-xs font-black uppercase tracking-wider text-slate-900">Terminal de Venda</span>
              </div>
              {cart.length > 0 && (
                <button
                  onClick={clearCart}
                  className="text-[10px] font-bold text-rose-700 bg-rose-500/15 hover:bg-rose-500/25 px-2 py-1 rounded-lg flex items-center gap-1"
                >
                  <Trash2 size={12} />
                  <span>Limpar</span>
                </button>
              )}
            </div>

            {/* Cart Items List */}
            <div className="flex-1 min-h-0 bg-white/70 backdrop-blur-xs rounded-2xl border border-slate-900/10 p-2.5 flex flex-col overflow-hidden shadow-inner my-1">
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-900/10 mb-1.5 shrink-0">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-700">Itens Lançados</span>
                <span className="text-[9px] font-bold text-slate-400 uppercase">Lista</span>
              </div>

              {cart.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-slate-400">
                  <ShoppingBag size={36} className="opacity-20 mb-2" />
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-600">Carrinho Vazio</p>
                  <p className="text-[10px] text-slate-400 mt-1">Selecione produtos ao lado para incluir na venda</p>
                </div>
              ) : (
                <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 custom-scrollbar pr-1">
                  {cart.map((item, index) => (
                    <div key={index} className="bg-white/90 border border-slate-900/10 rounded-xl p-2 flex items-center justify-between gap-2 shadow-xs">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-slate-900 truncate">{item.name}</span>
                          {item.dimensions && (
                            <span className="text-[9px] font-mono bg-slate-900/10 text-slate-800 px-1.5 py-0.5 rounded">
                              {item.dimensions}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-600 font-mono mt-0.5">
                          {item.quantity}x R$ {item.price.toFixed(2)} = <strong className="text-slate-900">R$ {((item.area ? item.price * item.area * item.quantity : item.price * item.quantity) - (item.discountValue || 0)).toFixed(2)}</strong>
                        </div>
                        {item.materiasPrimasConsumidas && item.materiasPrimasConsumidas.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {item.materiasPrimasConsumidas.map((mp, mpIdx) => (
                              <span key={mpIdx} className="inline-flex items-center gap-0.5 text-[9px] bg-primary-500/10 text-primary-800 font-medium px-1.5 py-0.2 rounded border border-primary-500/20">
                                <Layers size={8} className="text-primary-600" />
                                {mp.name}: {mp.quantity} {mp.unit}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => updateCartItemQuantity(index, item.quantity - 1)}
                          className="w-6 h-6 bg-slate-900/5 hover:bg-slate-900/10 rounded-lg flex items-center justify-center font-bold text-slate-800 text-xs"
                          title="Diminuir quantidade"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={item.quantity}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => updateCartItemQuantity(index, e.target.value === '' ? 0 : Number(e.target.value))}
                          className="w-12 h-6 text-center text-xs font-bold font-mono text-slate-900 bg-slate-900/5 border border-slate-900/10 rounded px-1"
                          title="Digite a quantidade livremente"
                        />
                        <button
                          onClick={() => updateCartItemQuantity(index, item.quantity + 1)}
                          className="w-6 h-6 bg-slate-900/5 hover:bg-slate-900/10 rounded-lg flex items-center justify-center font-bold text-slate-800 text-xs"
                          title="Aumentar quantidade"
                        >
                          +
                        </button>
                        <button
                          onClick={() => {
                            const product = products.find(p => p.id === item.productId);
                            if (product && (product.unitType === 'm2' || product.unitType === 'metro')) {
                              setEditingCartItemIndex(index);
                              setEditingCartItemData({ ...item });
                              setDimensionModalProduct(product);
                              setDimQuantity(Number(item.quantity) || 1);
                              const savedDimensions = parseSavedDimensions(item, product);
                              setDimWidth(savedDimensions.width);
                              setDimHeight(savedDimensions.height);
                              return;
                            }
                            setEditingCartItemIndex(index);
                            setEditingCartItemData({ ...item });
                          }}
                          className="p-1 text-slate-600 hover:bg-slate-900/10 rounded-lg"
                          title="Editar item"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          onClick={() => removeFromCart(index)}
                          className="p-1 text-rose-600 hover:bg-rose-500/10 rounded-lg"
                          title="Remover item"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Rodapé do card de itens com quantidade total e soma no canto inferior direito */}
              {cart.length > 0 && (
                <div className="pt-2 mt-1.5 border-t border-slate-900/10 flex items-center justify-between text-right shrink-0">
                  <span className="text-[10px] font-bold text-slate-500 uppercase">Resumo</span>
                  <div className="text-right">
                    <span className="text-xs font-bold text-slate-800 block">{cart.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} itens</span>
                    <span className="text-xs font-black text-slate-900 font-mono">R$ {cartSubtotal.toFixed(2).replace('.', ',')}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Total da Nota — no rodapé do carrinho */}
            <div className="my-2 p-3 bg-slate-900/5 rounded-2xl border border-slate-900/10 flex items-center justify-between shrink-0">
              <div>
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-900/60 block">Total da Nota</span>
                <h2 className="text-2xl sm:text-3xl font-black text-slate-900 font-mono">
                  R$ {total.toFixed(2).replace('.', ',')}
                </h2>
                {saleDiscountValue > 0 && (
                  <span className="text-[10px] font-bold text-emerald-700 block">
                    Desconto: -R$ {saleDiscountValue.toFixed(2).replace('.', ',')}
                  </span>
                )}
                {saleCreditApplied > 0 && (
                  <span className="text-[10px] font-bold text-blue-700 block">
                    Crédito: -R$ {saleCreditApplied.toFixed(2).replace('.', ',')}
                  </span>
                )}
              </div>
              <Badge className="bg-slate-900 text-white px-2.5 py-1 rounded-full text-[10px] font-mono">
                {cart.length} {cart.length === 1 ? 'item' : 'itens'}
              </Badge>
            </div>

            {/* Bottom Actions */}
            <div className="pt-2 border-t border-slate-900/10 flex flex-col gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsNotaObservacoesModalOpen(true)}
                  className="w-full p-2.5 bg-white/80 hover:bg-white text-slate-800 border border-slate-900/10 rounded-xl shadow-sm text-xs font-bold uppercase flex items-center justify-center gap-1.5"
                  title="Observações da Nota"
                >
                  <FileText size={15} />
                  <span>Observações da Nota</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={clearCart}
                  disabled={cart.length === 0}
                  className="px-3 py-2.5 bg-slate-900/10 hover:bg-slate-900/15 text-slate-800 font-black uppercase text-xs rounded-xl disabled:opacity-40 transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => setIsPaymentModalOpen(true)}
                  disabled={cart.length === 0}
                  className="px-3 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-black uppercase text-xs rounded-xl shadow-md disabled:opacity-40 flex items-center justify-center gap-1.5 transition-all"
                >
                  <CheckCircle2 size={16} />
                  <span>Cobrar Pedido</span>
                </button>
              </div>
            </div>
          </div>

          {/* Direita: Catálogo de Produtos e Insumos */}
          <div className="flex-1 min-h-0 bg-slate-950/40 p-4 flex flex-col overflow-hidden">
            {/* Search & Category Filter */}
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4 shrink-0">
              <div className="relative flex-1 min-w-[200px]">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
                <input
                  type="text"
                  value={productSearch}
                  onChange={e => setProductSearch(e.target.value)}
                  placeholder="Buscar produtos por nome ou código..."
                  className="w-full bg-white/5 border border-white/10 rounded-xl py-2 pl-9 pr-3 text-xs text-white placeholder:text-white/30 outline-none focus:border-primary-500"
                />
              </div>

              <div className="flex items-center gap-2 overflow-x-auto custom-scrollbar">
                <button
                  onClick={() => setSelectedCategory('all')}
                  className={cn(
                    "px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap",
                    selectedCategory === 'all' ? "bg-primary-500 text-slate-900" : "bg-white/5 text-white/50 hover:bg-white/10"
                  )}
                >
                  Todos
                </button>
                {categories.map(cat => (
                  <button
                    key={cat}
                    onClick={() => setSelectedCategory(cat)}
                    className={cn(
                      "px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap",
                      selectedCategory === cat ? "bg-primary-500 text-slate-900" : "bg-white/5 text-white/50 hover:bg-white/10"
                    )}
                  >
                    {cat}
                  </button>
                ))}
                <button
                  onClick={() => setIsQuickProductModalOpen(true)}
                  className="px-3 py-1.5 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-1 whitespace-nowrap"
                >
                  <Plus size={12} />
                  <span>Cadastrar Item</span>
                </button>
              </div>
            </div>

            {/* Products Grid */}
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pr-1">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 xl:grid-cols-4 gap-3">
                {filteredProducts.map(product => {
                  const inCartIndex = cart.findIndex(ci => ci.product.id === product.id);
                  const isInCart = inCartIndex >= 0;
                  return (
                    <div
                      key={product.id}
                      onClick={() => {
                        if (isInCart) {
                          setCart(cart.filter((_, idx) => idx !== inCartIndex));
                        } else {
                          handleAddProductToCart(product);
                        }
                      }}
                      className={cn(
                        "border rounded-2xl p-3 cursor-pointer transition-all flex flex-col justify-between group active:scale-95",
                        isInCart
                          ? "bg-primary-950/25 border-primary-500/40 opacity-50 hover:opacity-80"
                          : "bg-white/5 hover:bg-white/10 border-white/10 hover:border-primary-500/40"
                      )}
                    >
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className={cn("text-[9px] font-mono uppercase truncate", isInCart ? "text-primary-300 font-bold" : "text-white/40")}>
                            {isInCart ? '✓ Adicionado' : (product.code || product.category || 'ITEM')}
                          </span>
                          <span className="text-[9px] font-black text-primary-400 bg-primary-500/10 px-1.5 py-0.5 rounded">
                            {product.unitType === 'm2' ? 'm²' : product.unitType === 'metro' ? 'm' : 'un'}
                          </span>
                        </div>
                        <h4 className={cn("text-xs font-bold line-clamp-2 leading-snug", isInCart ? "text-white/80" : "text-white group-hover:text-primary-300")}>
                          {product.name}
                        </h4>
                      </div>
                      <div className="mt-3 pt-2 border-t border-white/5 flex items-center justify-between">
                        <span className="text-xs font-black text-emerald-400 font-mono">
                          R$ {product.price.toFixed(2)}
                        </span>
                        <span className={cn("text-[10px] font-bold", isInCart ? "text-rose-400" : "text-white/40")}>
                          {isInCart ? 'Remover' : (product.stock !== undefined ? `${product.stock} em est.` : '')}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Histórico de Vendas */}
      {activeTab === 'historico' && (
        <div className="flex-1 min-h-0 p-4 sm:p-6 flex flex-col overflow-hidden">
          {/* Filters Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4 shrink-0">
            <div className="flex items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={e => setHistorySearch(e.target.value)}
                  placeholder="Buscar por cliente ou ID da nota..."
                  className="w-full bg-white/5 border border-white/10 rounded-xl py-2 pl-9 pr-3 text-xs text-white placeholder:text-white/30 outline-none focus:border-primary-500"
                />
              </div>
              <select
                value={historyStatusFilter || 'all'}
                onChange={e => setHistoryStatusFilter(e.target.value)}
                className="bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-primary-500"
              >
                <option value="all" className="bg-slate-900">Todos os Status</option>
                <option value="completed" className="bg-slate-900">Quitados (100%)</option>
                <option value="pending" className="bg-slate-900">Com Saldo Pendente</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="date"
                value={historyDateFrom}
                onChange={e => setHistoryDateFrom(e.target.value)}
                className="bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
              />
              <span className="text-white/40 text-xs">até</span>
              <input
                type="date"
                value={historyDateTo}
                onChange={e => setHistoryDateTo(e.target.value)}
                className="bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
              />
            </div>
          </div>

          {/* Sales History Table */}
          <div className="flex-1 min-h-0 bg-white/5 border border-white/10 rounded-2xl overflow-y-auto custom-scrollbar">
            <table className="w-full text-left text-xs">
              <thead className="bg-white/5 text-white/50 uppercase text-[10px] font-black tracking-wider sticky top-0 backdrop-blur-md">
                <tr>
                  <th className="p-3">Data / Hora</th>
                  <th className="p-3">Cliente</th>
                  <th className="p-3">Itens</th>
                  <th className="p-3">Total</th>
                  <th className="p-3">Recebido</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {visibleSalesHistory.map(sale => {
                  const down = sale.downPayment ?? sale.receivedValue ?? 0;
                  const balance = Math.max(0, sale.total - down);
                  const isPending = balance > 0 || sale.status === 'pending';

                  return (
                    <tr key={sale.id} className="hover:bg-white/5 transition-colors">
                      <td className="p-3 text-white/60 font-mono text-[11px]">
                        <div>{new Date(sale.createdAt).toLocaleDateString('pt-BR')} {new Date(sale.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>
                        <button
                          onClick={() => handleCopyField(sale.id, sale.id, 'nota')}
                          title="Clique para copiar o código da nota/pedido"
                          className="inline-flex items-center gap-1 text-[9px] text-white/40 hover:text-primary-300 font-mono mt-0.5 transition-colors group cursor-pointer"
                        >
                          <span>#{sale.id.slice(-8).toUpperCase()}</span>
                          {copiedSaleField?.id === sale.id && copiedSaleField?.field === 'nota' ? (
                            <span className="text-[8px] font-bold text-emerald-400 bg-emerald-500/20 px-1 py-0.2 rounded">Copiado!</span>
                          ) : (
                            <Copy size={9} className="opacity-0 group-hover:opacity-100 transition-opacity" />
                          )}
                        </button>
                      </td>
                      <td className="p-3 font-bold text-white">
                        <button
                          onClick={() => handleCopyField(sale.customerName || 'Cliente de Balcão', sale.id, 'cliente')}
                          title="Clique para copiar o nome do cliente"
                          className="inline-flex items-center gap-1.5 text-left font-bold text-white hover:text-primary-300 transition-colors group cursor-pointer"
                        >
                          <span className="truncate max-w-[180px]">{sale.customerName || 'Cliente de Balcão'}</span>
                          {copiedSaleField?.id === sale.id && copiedSaleField?.field === 'cliente' ? (
                            <span className="text-[8px] font-bold text-emerald-400 bg-emerald-500/20 px-1.5 py-0.5 rounded">Copiado!</span>
                          ) : (
                            <Copy size={11} className="opacity-0 group-hover:opacity-100 text-white/40 group-hover:text-primary-300 transition-opacity" />
                          )}
                        </button>
                      </td>
                      <td className="p-3 text-white/70 max-w-[200px] truncate">
                        {sale.items.map(i => `${i.quantity}x ${i.name}`).join(', ')}
                      </td>
                      <td className="p-3 font-black text-white font-mono">
                        R$ {sale.total.toFixed(2)}
                      </td>
                      <td className="p-3 font-black text-emerald-400 font-mono">
                        R$ {down.toFixed(2)}
                      </td>
                      <td className="p-3">
                        <Badge variant={isPending ? 'warning' : 'success'} className="text-[9px]">
                          {isPending ? `Pendente (R$ ${balance.toFixed(2)})` : 'Quitado'}
                        </Badge>
                      </td>
                      <td className="p-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {isPending && (
                            <button
                              onClick={() => {
                                setSettlingOrder(sale);
                                // Ao abrir "Quitar", não preencher automaticamente o novo valor.
                                // O valor exibido para quitação deve ser informado manualmente pelo usuário.
                                setSettleAmount(0);
                                setIsSettleModalOpen(true);
                              }}
                              className="px-2.5 py-1 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all"
                            >
                              Quitar
                            </button>
                          )}
                          {!sale.serviceStatus || PRE_PRODUCAO_STATUSES.includes(sale.serviceStatus) ? (
                            <button
                              onClick={() => handleLancarProducao(sale)}
                              disabled={lancandoProducaoId === sale.id}
                              className="px-2.5 py-1 bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all disabled:opacity-50 disabled:cursor-wait whitespace-nowrap"
                              title="Enviar esta venda direto para a esteira de Produção"
                            >
                              {lancandoProducaoId === sale.id ? 'Enviando...' : '🏭 Lançar Produção'}
                            </button>
                          ) : (
                            <button
                              onClick={() => handleRemoverDaProducao(sale)}
                              disabled={lancandoProducaoId === sale.id}
                              className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all disabled:opacity-50 disabled:cursor-wait whitespace-nowrap"
                              title="Desmarcar lançamento e remover da esteira de Produção"
                            >
                              {lancandoProducaoId === sale.id ? 'Removendo...' : '❌ Desmarcar'}
                            </button>
                          )}
                          <button
                            onClick={() => {
                              setViewingReceiptOrder(sale);
                              setIsReceiptModalOpen(true);
                            }}
                            className="p-1.5 bg-white/10 hover:bg-white/20 text-white rounded-lg transition-all"
                            title="Ver Recibo"
                          >
                            <Receipt size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Controles de Carregamento Sob Demanda */}
            {filteredSalesHistory.length > 0 && (
              <div className="p-3 bg-slate-950/80 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-white/50 text-[11px]">
                  Mostrando <strong className="text-white">{visibleSalesHistory.length}</strong> de <strong className="text-white">{filteredSalesHistory.length}</strong> vendas
                </span>
                <div className="flex items-center gap-2">
                  {visibleSalesHistory.length < filteredSalesHistory.length ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setHistoryDisplayLimit(prev => prev + 20)}
                        className="px-3 py-1.5 rounded-lg bg-primary-600 hover:bg-primary-500 text-white font-bold text-[11px] transition-colors"
                      >
                        + Carregar mais 20
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryDisplayLimit(filteredSalesHistory.length)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white/80 hover:text-white text-[11px] transition-colors border border-white/10"
                      >
                        Carregar Todas ({filteredSalesHistory.length})
                      </button>
                    </>
                  ) : filteredSalesHistory.length > 15 ? (
                    <button
                      type="button"
                      onClick={() => setHistoryDisplayLimit(15)}
                      className="px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-white/60 hover:text-white text-[10px] transition-colors"
                    >
                      Voltar ao Modo Leve (15)
                    </button>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab: Serviços & O.S. */}
      {activeTab === 'servicos' && (
        <div className="flex-1 min-h-0 p-4 sm:p-6 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-black uppercase tracking-wider text-white">Ordens de Serviço</h3>
            <select
              value={serviceStatusFilter || 'all'}
              onChange={e => setServiceStatusFilter(e.target.value)}
              className="bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
            >
              <option value="all" className="bg-slate-900">Todos os Status</option>
              <option value="pedido_recebido" className="bg-slate-900">Pedido Recebido</option>
              <option value="em_producao" className="bg-slate-900">Em Produção</option>
              <option value="pronto" className="bg-slate-900">Pronto para Retirada</option>
              <option value="entregue" className="bg-slate-900">Entregue</option>
            </select>
          </div>
          <div className="flex-1 min-h-0 bg-white/5 border border-white/10 rounded-2xl overflow-y-auto custom-scrollbar p-3">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {servicesList
                .filter(s => serviceStatusFilter === 'all' || s.status === serviceStatusFilter)
                .map(serv => (
                  <div key={serv.id} className="bg-white/5 border border-white/10 rounded-xl p-3 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[10px] font-mono text-white/50">O.S. #{serv.id.slice(-6)}</span>
                        <Badge variant="outline" className="text-[9px] uppercase">{serv.status || 'Recebido'}</Badge>
                      </div>
                      <h4 className="text-xs font-bold text-white">{serv.title || serv.service_name || 'Serviço'}</h4>
                      <p className="text-[11px] text-white/60 mt-1">Cliente: {serv.customer_name || 'Balcão'}</p>
                    </div>
                    <div className="mt-3 pt-2 border-t border-white/5 flex items-center justify-between text-xs font-mono">
                      <span className="text-white/40">{serv.created_at ? new Date(serv.created_at).toLocaleDateString('pt-BR') : ''}</span>
                      <span className="font-bold text-emerald-400">R$ {Number(serv.value || 0).toFixed(2)}</span>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab: Orçamentos */}
      {activeTab === 'orcamentos' && (
        <div className="flex-1 min-h-0 p-4 sm:p-6 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-black uppercase tracking-wider text-white">Orçamentos Emitidos</h3>
          </div>
          <div className="flex-1 min-h-0 bg-white/5 border border-white/10 rounded-2xl overflow-y-auto custom-scrollbar">
            <table className="w-full text-left text-xs">
              <thead className="bg-white/5 text-white/50 uppercase text-[10px] font-black tracking-wider sticky top-0 backdrop-blur-md">
                <tr>
                  <th className="p-3">Data</th>
                  <th className="p-3">Número</th>
                  <th className="p-3">Cliente</th>
                  <th className="p-3">Valor Total</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {orcamentosList.map(o => (
                  <tr key={o.id} className="hover:bg-white/5 transition-colors cursor-pointer" onClick={() => setViewingOrcamentoPos(o)}>
                    <td className="p-3 text-white/60 font-mono">{o.created_at ? new Date(o.created_at).toLocaleDateString('pt-BR') : ''}</td>
                    <td className="p-3 font-mono font-bold text-white">{o.numero || o.id.slice(-6)}</td>
                    <td className="p-3 font-bold text-white">{o.customer_name || 'Cliente'}</td>
                    <td className="p-3 font-mono font-black text-emerald-400">R$ {Number(o.total || 0).toFixed(2)}</td>
                    <td className="p-3"><Badge variant="outline" className="text-[9px] uppercase">{o.status || 'Rascunho'}</Badge></td>
                    <td className="p-3 text-right">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setViewingOrcamentoPos(o);
                        }}
                        className="px-2.5 py-1 bg-primary-500/20 hover:bg-primary-500/30 text-primary-300 rounded-lg text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1"
                      >
                        <Eye size={12} />
                        <span>Ver / Imprimir</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: Contratos */}
      {activeTab === 'contratos' && (
        <div className="flex-1 min-h-0 p-4 sm:p-6 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-black uppercase tracking-wider text-white">Contratos de Prestação de Serviço</h3>
          </div>
          <div className="flex-1 min-h-0 bg-white/5 border border-white/10 rounded-2xl overflow-y-auto custom-scrollbar">
            <table className="w-full text-left text-xs">
              <thead className="bg-white/5 text-white/50 uppercase text-[10px] font-black tracking-wider sticky top-0 backdrop-blur-md">
                <tr>
                  <th className="p-3">Data</th>
                  <th className="p-3">Contrato #</th>
                  <th className="p-3">Cliente</th>
                  <th className="p-3">Valor</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {contratosList.map(c => (
                  <tr key={c.id} className="hover:bg-white/5">
                    <td className="p-3 text-white/60 font-mono">{c.created_at ? new Date(c.created_at).toLocaleDateString('pt-BR') : ''}</td>
                    <td className="p-3 font-mono font-bold text-white">{c.numero || c.id.slice(-6)}</td>
                    <td className="p-3 font-bold text-white">{c.customer_name || 'Cliente'}</td>
                    <td className="p-3 font-mono font-black text-emerald-400">R$ {Number(c.total || 0).toFixed(2)}</td>
                    <td className="p-3"><Badge variant="outline" className="text-[9px] uppercase">{c.status || 'Ativo'}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab: Estoque */}
      {activeTab === 'estoque' && (
        <div className="flex-1 min-h-0 p-3 sm:p-4 overflow-y-auto custom-scrollbar">
          <InventoryModule currentCompany={currentCompany} user={user} />
        </div>
      )}

      {/* Tab: Clientes */}
      {activeTab === 'clientes' && (
        <div className="flex-1 min-h-0 p-4 sm:p-6 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-black uppercase tracking-wider text-white">Base de Clientes</h3>
          </div>
          <div className="flex-1 min-h-0 bg-white/5 border border-white/10 rounded-2xl overflow-y-auto custom-scrollbar">
            <table className="w-full text-left text-xs">
              <thead className="bg-white/5 text-white/50 uppercase text-[10px] font-black tracking-wider sticky top-0 backdrop-blur-md">
                <tr>
                  <th className="p-3">Nome</th>
                  <th className="p-3">Telefone</th>
                  <th className="p-3">E-mail</th>
                  <th className="p-3">Saldo Crédito</th>
                  <th className="p-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {customers.map(c => (
                  <tr key={c.id} className="hover:bg-white/5">
                    <td className="p-3 font-bold text-white">{c.name}</td>
                    <td className="p-3 font-mono text-white/70">{c.phone || '-'}</td>
                    <td className="p-3 text-white/60">{c.email || '-'}</td>
                    <td className="p-3 font-black text-blue-400 font-mono">R$ {Number(c.saldo_credito || 0).toFixed(2)}</td>
                    <td className="p-3 text-right">
                      <button
                        onClick={() => {
                          setSelectedCustomer(c);
                          setActiveTab('venda');
                        }}
                        className="px-2.5 py-1 bg-primary-500/20 hover:bg-primary-500/30 text-primary-300 rounded-lg text-[10px] font-bold uppercase tracking-wider"
                      >
                        Iniciar Venda
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* --- MODALS --- */}

      {/* Customer Selection Modal */}
      <Modal isOpen={isCustomerModalOpen} onClose={() => setIsCustomerModalOpen(false)} title="Selecionar Cliente" className="w-full max-w-[calc(100vw-24px)] sm:max-w-[500px] mx-auto p-4">
        <div className="space-y-3">
          <Input
            placeholder="Buscar por nome ou telefone..."
            value={customerSearch}
            onChange={e => setCustomerSearch(e.target.value)}
          />
          <div className="max-h-[300px] overflow-y-auto divide-y divide-white/5">
            <div
              onClick={() => {
                setSelectedCustomer(null);
                setIsCustomerModalOpen(false);
              }}
              className="p-3 hover:bg-white/5 rounded-xl cursor-pointer transition-all flex items-center justify-between"
            >
              <div>
                <h4 className="text-xs font-bold text-white">Cliente de Balcão (Não Identificado)</h4>
                <p className="text-[10px] text-white/40">Venda avulsa sem cadastro</p>
              </div>
              <ChevronRight size={14} className="text-white/40" />
            </div>

            {customers
              .filter(c => !customerSearch || c.name.toLowerCase().includes(customerSearch.toLowerCase()) || (c.phone && c.phone.includes(customerSearch)))
              .slice(0, 50)
              .map(c => (
                <div
                  key={c.id}
                  onClick={() => {
                    setSelectedCustomer(c);
                    setIsCustomerModalOpen(false);
                  }}
                  className="p-3 hover:bg-white/5 rounded-xl cursor-pointer transition-all flex items-center justify-between"
                >
                  <div>
                    <h4 className="text-xs font-bold text-white">{c.name}</h4>
                    <p className="text-[10px] text-white/50">{c.phone || c.email || 'Sem contato cadastrado'}</p>
                  </div>
                  {c.saldo_credito > 0 && (
                    <Badge variant="primary" className="text-[9px]">Crédito: R$ {Number(c.saldo_credito).toFixed(2)}</Badge>
                  )}
                </div>
              ))}
          </div>
        </div>
      </Modal>

      {/* Edit Cart Item Modal */}
      {editingCartItemIndex !== null && editingCartItemData && (
        <Modal isOpen={true} onClose={() => setEditingCartItemIndex(null)} title="Editar Item do Carrinho" className="w-full max-w-[calc(100vw-24px)] sm:max-w-[450px] mx-auto p-4">
          <div className="space-y-3">
            <div>
              <label className="text-[10px] font-black uppercase text-white/60 block mb-1">Nome / Descrição</label>
              <input
                type="text"
                value={editingCartItemData.name || ''}
                onChange={(e) => setEditingCartItemData({ ...editingCartItemData, name: e.target.value })}
                className="w-full h-9 bg-white/5 border border-white/10 rounded-lg px-3 text-xs text-white font-bold"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] font-black uppercase text-white/60 block mb-1">Quantidade</label>
                <input
                  type="number"
                  step="any"
                  value={editingCartItemData.quantity ?? 1}
                  onChange={(e) => setEditingCartItemData({ ...editingCartItemData, quantity: e.target.value === '' ? '' : Number(e.target.value) })}
                  className="w-full h-9 bg-white/5 border border-white/10 rounded-lg px-3 text-xs text-white font-bold"
                />
              </div>
              <div>
                <label className="text-[10px] font-black uppercase text-white/60 block mb-1">Preço Unitário (R$)</label>
                <input
                  type="number"
                  step="any"
                  value={editingCartItemData.price ?? 0}
                  onChange={(e) => setEditingCartItemData({ ...editingCartItemData, price: e.target.value === '' ? 0 : Number(e.target.value) })}
                  className="w-full h-9 bg-white/5 border border-white/10 rounded-lg px-3 text-xs text-white font-bold"
                />
              </div>
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-white/60 block mb-1">Medidas / Dimensões (Ex: 1.5x2m, A4)</label>
              <input
                type="text"
                value={editingCartItemData.dimensions || ''}
                onChange={(e) => setEditingCartItemData({ ...editingCartItemData, dimensions: e.target.value })}
                className="w-full h-9 bg-white/5 border border-white/10 rounded-lg px-3 text-xs text-white font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-white/60 block mb-1">Observações / Acabamentos do Item</label>
              <textarea
                rows={2}
                value={editingCartItemData.observacao || ''}
                onChange={(e) => setEditingCartItemData({ ...editingCartItemData, observacao: e.target.value })}
                className="w-full bg-white/5 border border-white/10 rounded-lg p-2.5 text-xs text-white font-medium resize-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" size="sm" onClick={() => setEditingCartItemIndex(null)}>Cancelar</Button>
              <Button size="sm" onClick={() => {
                setCart(prev => prev.map((it, i) => i === editingCartItemIndex ? { ...editingCartItemData, quantity: Number(editingCartItemData.quantity) || 1, price: Number(editingCartItemData.price) || 0 } : it));
                setEditingCartItemIndex(null);
              }}>Salvar Item</Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Payment & Checkout Modal */}
      {isPaymentModalOpen && paymentMethod === 'pix' && pixConfig && (() => {
        // Entrada parcial (ex.: 50 de uma nota de 100): o QR e a confirmação automática valem o valor da entrada
        const valorPixCobrado = downPayment !== '' && Number(downPayment) > 0 && Number(downPayment) < total ? Number(downPayment) : total;
        return (
        <PixPaymentModal
          isOpen
          onClose={() => setIsPaymentModalOpen(false)}
          payload={buildPixPayload({ key: pixConfig.key, keyType: pixConfig.keyType, beneficiaryName: pixConfig.beneficiaryName, city: pixConfig.city, amount: Number(valorPixCobrado.toFixed(2)) })}
          pixKey={pixConfig.key}
          amount={valorPixCobrado}
          beneficiaryName={pixConfig.beneficiaryName}
          bank={pixConfig.bank || undefined}
          confirmLabel={isSavingSale ? 'Processando...' : 'Confirmar Pagamento'}
          confirmDisabled={isSavingSale}
          onConfirm={() => { if (downPayment === '') setDownPayment(Number(total.toFixed(2))); setPaymentMethod('pix'); handleFinalizeSale(); }}
          onAutoPaid={(valorPago) => { avisoPixAutoRef.current = valorPago; if (downPayment === '') setDownPayment(Number(total.toFixed(2))); setPaymentMethod('pix'); handleFinalizeSale(); }}
          autoConfirm={{ companyId: currentCompany?.id || 'rafa-arts', saleId: null }}
        />
        );
      })()}
      <Modal isOpen={isPaymentModalOpen && !(paymentMethod === 'pix' && pixConfig)} onClose={() => setIsPaymentModalOpen(false)}
        title={paymentMethod === 'pix' ? 'PAGAMENTO VIA PIX' : 'Finalizar Cobrança'} size="sm"
        className="w-full max-w-[calc(100vw-24px)] sm:max-w-md mx-auto rounded-[22px] p-3 sm:p-4">
        {paymentMethod === 'pix' ? (
          <div className="space-y-4">
            {pixConfig ? null : (
              <div className="rounded-2xl border border-amber-500/20 bg-amber-500/10 p-5 text-center">
                <QrCode size={30} className="mx-auto mb-2 text-amber-300" />
                <p className="text-sm font-black text-white">PIX não configurado</p>
                <p className="text-[11px] text-white/55 mt-1">Cadastre a chave PIX da empresa nas configurações para gerar o QR Code e o PIX Copia e Cola.</p>
                <div className="pt-4"><Button variant="ghost" onClick={() => setIsPaymentModalOpen(false)}>Fechar</Button></div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="p-4 bg-white/5 rounded-2xl border border-white/10 flex items-center justify-between">
              <div><span className="text-[10px] uppercase font-bold text-white/50 block">Total a Pagar</span><h2 className="text-2xl font-black text-white font-mono">R$ {total.toFixed(2).replace('.', ',')}</h2></div>
              <div className="text-right"><span className="text-[10px] uppercase font-bold text-white/50 block">Cliente</span><span className="text-xs font-bold text-primary-300">{selectedCustomer?.name || 'Cliente de Balcão'}</span></div>
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase text-white/50 block mb-1.5">Forma de Pagamento</label>
              <div className="grid grid-cols-5 gap-1.5">
                {[{id:'pix',label:'PIX',icon:QrCode},{id:'dinheiro',label:'Dinheiro',icon:Banknote},{id:'cartao_credito',label:'Crédito',icon:CreditCard},{id:'cartao_debito',label:'Débito',icon:CreditCard},{id:'boleto',label:'Boleto',icon:FileText}].map(m => {
                  const isSelected=paymentMethod===m.id;
                  return <button key={m.id} type="button" onClick={()=>setPaymentMethod(m.id as any)} className={cn("py-2 px-1 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all duration-150 cursor-pointer active:scale-95",isSelected?"bg-primary-500/20 text-primary-300 border-primary-500/50 shadow-xs":"bg-white/[0.03] text-white/50 border-white/10 hover:bg-white/[0.08] hover:text-white")}>
                    <m.icon size={15} className={isSelected?"text-primary-300":"text-white/40"}/><span className="text-[8.5px] font-bold uppercase tracking-wider truncate w-full text-center">{m.label}</span>
                  </button>;
                })}
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1"><label className="text-[10px] font-bold uppercase text-white/50">Valor Recebido / Entrada (R$)</label>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={()=>setDownPayment(Number(total.toFixed(2)))} className="py-0.5 px-2 rounded-md text-[8px] font-bold uppercase tracking-wider bg-white/[0.04] hover:bg-white/[0.08] text-white/60 hover:text-white border border-white/10">Total ({total.toFixed(2).replace('.',',')})</button>
                  <button type="button" onClick={()=>setDownPayment(Number((total/2).toFixed(2)))} className="py-0.5 px-2 rounded-md text-[8px] font-bold uppercase tracking-wider bg-white/[0.04] hover:bg-white/[0.08] text-white/60 hover:text-white border border-white/10">50%</button>
                  <button type="button" onClick={()=>setDownPayment(0)} className="py-0.5 px-2 rounded-md text-[8px] font-bold uppercase tracking-wider bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30">Sem Entrada (R$ 0)</button>
                </div>
              </div>
              <Input type="number" placeholder={`Total: ${total.toFixed(2)}`} value={downPayment} onChange={e=>setDownPayment(e.target.value===''?'':Number(e.target.value))}/>
              {downPayment!==''&&Number(downPayment)<total&&<p className="text-[10px] text-amber-300 font-bold mt-1">Saldo restante de R$ {(total-Number(downPayment)).toFixed(2)} ficará pendente.</p>}
            </div>
            <div><label className="text-[10px] font-bold uppercase text-white/50 block mb-1">Previsão de Entrega (Opcional)</label><input type="datetime-local" value={scheduledFor} onChange={e=>setScheduledFor(e.target.value)} className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-primary-500"/></div>
            <div><label className="text-[10px] font-bold uppercase text-amber-300/80 block mb-1">Data/Hora da Nota — retroativa (Opcional)</label><input type="datetime-local" value={retroDate} max={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)} onChange={e=>setRetroDate(e.target.value)} className="w-full bg-white/5 border border-amber-500/30 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-amber-400"/>{retroDate&&<p className="text-[10px] text-amber-300 font-bold mt-1">A nota e a entrada serão lançadas em {new Date(retroDate).toLocaleString('pt-BR')}.</p>}</div>
            <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
              <button type="button" className="px-4 py-2 rounded-xl text-xs font-bold text-white/60 hover:text-white hover:bg-white/5" onClick={()=>setIsPaymentModalOpen(false)}>Cancelar</button>
              <button type="button" onClick={handleFinalizeSale} disabled={isSavingSale} className="px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-primary-500/20 hover:bg-primary-500/30 text-primary-300 border border-primary-500/40 flex items-center gap-1.5">
                <CheckCircle2 size={15}/><span>{isSavingSale?'Processando...':(downPayment===''||Number(downPayment)>=total?'Confirmar e Emitir (Quitado)':'Salvar Entrada / A Prazo')}</span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Sale Discount Modal */}
      <Modal isOpen={isSaleDiscountModalOpen} onClose={() => setIsSaleDiscountModalOpen(false)} title="Aplicar Desconto na Venda">
        <div className="space-y-4">
          <div>
            <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Valor do Desconto (R$)</label>
            <Input
              type="number"
              placeholder="0,00"
              value={saleDiscountValue || ''}
              onChange={e => setSaleDiscountValue(Number(e.target.value) || 0)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setIsSaleDiscountModalOpen(false)}>
              Fechar
            </Button>
            <Button variant="primary" onClick={() => setIsSaleDiscountModalOpen(false)}>
              Aplicar
            </Button>
          </div>
        </div>
      </Modal>

      {/* Dimension Modal (m2 / metro) */}
      <Modal
        isOpen={!!dimensionModalProduct}
        onClose={() => {
          setDimensionModalProduct(null);
          setEditingCartItemIndex(null);
          setEditingCartItemData(null);
        }}
        title={dimensionModalProduct?.unitType === 'metro' ? `📏 Venda por Metro Linear: ${dimensionModalProduct?.name}` : `📐 Medidas do Item: ${dimensionModalProduct?.name}`}
      >
        <div className="space-y-4">
          {dimensionModalProduct?.unitType === 'metro' ? (
            <div className="p-3 bg-primary-500/10 border border-primary-500/30 rounded-xl space-y-3">
              <div>
                <label className="text-[10px] font-black uppercase text-primary-300 block mb-1">
                  Metros Lineares Desejados (m)
                </label>
                <Input
                  placeholder="Ex: 2.50 metros"
                  value={dimWidth}
                  onChange={e => setDimWidth(e.target.value)}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-white/70">
                <span>Consumo da Bobina:</span>
                <span className="font-bold text-primary-300 font-mono">
                  {((parseFloat(dimWidth.replace(',', '.')) || 0) * (dimQuantity || 1)).toFixed(2)} m linear
                </span>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Largura (m)</label>
                <Input
                  placeholder="Ex: 1.50"
                  value={dimWidth}
                  onChange={e => setDimWidth(e.target.value)}
                />
              </div>
              {dimensionModalProduct?.unitType === 'm2' && (
                <div>
                  <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Altura (m)</label>
                  <Input
                    placeholder="Ex: 2.00"
                    value={dimHeight}
                    onChange={e => setDimHeight(e.target.value)}
                  />
                </div>
              )}
            </div>
          )}
          <div>
            <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Quantidade de Peças / Pedidos</label>
            <Input
              type="number"
              value={dimQuantity}
              onChange={e => setDimQuantity(Number(e.target.value) || 1)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => {
              setDimensionModalProduct(null);
              setEditingCartItemIndex(null);
              setEditingCartItemData(null);
            }}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={handleConfirmDimensionItem}>
              {editingCartItemIndex !== null ? 'Atualizar Item' : 'Adicionar ao Pedido'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Quick Product Modal */}
      <Modal isOpen={isQuickProductModalOpen} onClose={() => setIsQuickProductModalOpen(false)} title="Cadastro Rápido de Item" className="w-full max-w-[calc(100vw-24px)] sm:max-w-[500px] mx-auto p-4">
        <div className="space-y-4">
          <div>
            <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Nome do Produto / Insumo</label>
            <Input
              placeholder="Ex: Lona 440g Fosca"
              value={quickProductName}
              onChange={e => setQuickProductName(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Preço de Venda (R$)</label>
              <Input
                placeholder="0,00"
                value={quickProductPrice}
                onChange={e => setQuickProductPrice(e.target.value)}
              />
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Unidade</label>
              <select
                value={quickProductUnit || 'metro'}
                onChange={e => setQuickProductUnit(e.target.value as any)}
                className="w-full h-10 bg-white/5 border border-white/10 rounded-xl px-3 text-xs text-white outline-none focus:border-primary-500"
              >
                <option value="metro" className="bg-slate-900">Metro Linear (m)</option>
                <option value="etiqueta" className="bg-slate-900">Etiqueta Adesiva</option>
                <option value="un" className="bg-slate-900">Unidade (un)</option>
              </select>
            </div>
          </div>
          <div>
            <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Categoria (Opcional)</label>
            <Input
              placeholder="Ex: Impressão Digital, Fachadas..."
              value={quickProductCategory || ''}
              onChange={(e: any) => setQuickProductCategory(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setIsQuickProductModalOpen(false)}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={handleSaveQuickProduct}>
              Cadastrar e Usar
            </Button>
          </div>
        </div>
      </Modal>

      {/* Nota Observacoes Modal */}
      <Modal isOpen={isNotaObservacoesModalOpen} onClose={() => setIsNotaObservacoesModalOpen(false)} title="Observações da Nota">
        <div className="space-y-3">
          <textarea
            value={orderObservacoes || ''}
            onChange={e => setOrderObservacoes(e.target.value)}
            placeholder="Instruções de acabamento, entrega ou observações gerais..."
            className="w-full bg-white/5 border border-white/10 rounded-xl p-3 text-xs text-white placeholder:text-white/30 outline-none focus:border-primary-500 min-h-[100px]"
          />
          <div className="flex justify-end gap-2">
            <Button variant="primary" onClick={() => setIsNotaObservacoesModalOpen(false)}>
              Concluir
            </Button>
          </div>
        </div>
      </Modal>

      {/* Settle Debt Modal */}
      <Modal isOpen={isSettleModalOpen} onClose={() => setIsSettleModalOpen(false)} title="Quitar Débito da Venda" size="sm">
        <div className="space-y-4">
          <div className="p-3 bg-white/5 rounded-xl text-xs space-y-1">
            <p className="text-white/60">Cliente: <strong className="text-white">{settlingOrder?.customerName}</strong></p>
            <p className="text-white/60">Total da Nota: <strong className="text-white">R$ {settlingOrder?.total.toFixed(2)}</strong></p>
          </div>
          <div>
            <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Valor a Quitar Agora (R$)</label>
            <Input
              type="number"
              value={settleAmount}
              onChange={(e: any) => setSettleAmount(Number(e.target.value) || 0)}
            />
          </div>
          <div>
            <label className="text-[10px] font-black uppercase text-white/50 block mb-1">Forma de Pagamento</label>
            <select
              value={settleMethod || 'dinheiro'}
              onChange={e => setSettleMethod(e.target.value as any)}
              className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none"
            >
              <option value="pix" className="bg-slate-900">PIX</option>
              <option value="dinheiro" className="bg-slate-900">Dinheiro</option>
              <option value="cartao_credito" className="bg-slate-900">Cartão de Crédito</option>
              <option value="cartao_debito" className="bg-slate-900">Cartão de Débito</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setIsSettleModalOpen(false)}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={handleSettleDebt}>
              Registrar Pagamento
            </Button>
          </div>
        </div>
      </Modal>

      {/* Success Modal */}
      <Modal isOpen={isSuccessModalOpen} onClose={() => setIsSuccessModalOpen(false)} title="Venda Concluída!">
        <div className="text-center space-y-4 py-3">
          <div className="w-16 h-16 bg-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto">
            <CheckCircle2 size={36} />
          </div>
          <div>
            <h3 className="text-base font-black text-white">Pedido #{lastFinalizedOrder?.id.slice(-6).toUpperCase()}</h3>
            {lastFinalizedOrder?._pendingSync ? (
              <p className="text-xs text-amber-300 mt-1">Sem internet: venda salva neste aparelho. Será enviada ao sistema automaticamente quando a conexão voltar — não limpe os dados do navegador até lá.</p>
            ) : (
              <p className="text-xs text-white/60 mt-1">Lançamento registrado e integrado ao sistema.</p>
            )}
          </div>
          <div className="flex justify-center gap-2 pt-2 flex-wrap">
            <Button
              variant="outline"
              onClick={() => {
                setIsSuccessModalOpen(false);
                if (lastFinalizedOrder) {
                  setViewingReceiptOrder(lastFinalizedOrder);
                  setIsReceiptModalOpen(true);
                }
              }}
              className="gap-1.5"
            >
              <Receipt size={14} />
              <span>Ver Comprovante</span>
            </Button>
            {lastFinalizedOrder && !lastFinalizedOrder._pendingSync && lastFinalizedOrder.status === 'pending' && pixConfig && (
              <Button variant="outline" onClick={() => setCobrancaOrder(lastFinalizedOrder)} className="gap-1.5">
                <QrCode size={14} />
                <span>Cobrar saldo PIX</span>
              </Button>
            )}
            {lastFinalizedOrder && !lastFinalizedOrder._pendingSync && (
              <Button
                variant="secondary"
                onClick={async () => {
                  await handleLancarProducao(lastFinalizedOrder);
                  setIsSuccessModalOpen(false);
                }}
                disabled={lancandoProducaoId === lastFinalizedOrder.id}
                className="gap-1.5"
              >
                <span>{lancandoProducaoId === lastFinalizedOrder.id ? 'Enviando...' : '🏭 Lançar Produção'}</span>
              </Button>
            )}
            <Button variant="primary" onClick={() => setIsSuccessModalOpen(false)}>
              Nova Venda
            </Button>
          </div>
        </div>
      </Modal>

      {cobrancaOrder && pixConfig && (
        <EnviarCobrancaModal
          order={cobrancaOrder}
          telefoneInicial={cobrancaOrder.customerPhone}
          pix={pixConfig}
          companyId={currentCompany?.id || 'rafa-arts'}
          onClose={() => setCobrancaOrder(null)}
        />
      )}

      {/* Receipt Modal */}
      <Modal isOpen={isReceiptModalOpen} onClose={() => setIsReceiptModalOpen(false)} title="Comprovante de Venda" size="sm" className="max-w-md mx-auto rounded-2xl p-3 sm:p-4">
        <div className="space-y-4">
          <div className="p-4 bg-white text-slate-900 rounded-xl font-mono text-xs space-y-2 border border-slate-200">
            <div className="text-center pb-2 border-b border-slate-300">
              <h3 className="font-bold text-sm">{currentCompany?.name || 'Rafa Arts Graphics'}</h3>
              <p className="text-[10px] text-slate-500">Comprovante de Venda</p>
              <p className="text-[10px] text-slate-400">ID: {viewingReceiptOrder?.id}</p>
            </div>
            <div className="text-[11px] space-y-1">
              <p><strong>Data:</strong> {viewingReceiptOrder ? new Date(viewingReceiptOrder.createdAt).toLocaleString('pt-BR') : ''}</p>
              <p><strong>Cliente:</strong> {viewingReceiptOrder?.customerName || 'Cliente de Balcão'}</p>
            </div>
            <div className="py-2 border-t border-b border-slate-300 space-y-1">
              {viewingReceiptOrder?.items.map((item, idx) => (
                <div key={idx} className="flex justify-between">
                  <span>{item.quantity}x {item.name} {item.dimensions ? `(${item.dimensions})` : ''}</span>
                  <span>R$ {((item.area ? item.price * item.area * item.quantity : item.price * item.quantity) - (item.discountValue || 0)).toFixed(2)}</span>
                </div>
              ))}
            </div>
            <div className="space-y-1 pt-1 text-right">
              <p className="text-sm font-bold">Total: R$ {viewingReceiptOrder?.total.toFixed(2)}</p>
              <p className="text-emerald-700">Recebido: R$ {(viewingReceiptOrder?.downPayment ?? viewingReceiptOrder?.receivedValue ?? 0).toFixed(2)}</p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setIsReceiptModalOpen(false)}>
              Fechar
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                window.print();
              }}
              className="gap-1.5"
            >
              <Printer size={14} />
              <span>Imprimir</span>
            </Button>
          </div>
        </div>
      </Modal>

      {/* POS Orcamento Preview Modal (Simples / Detalhado) */}
      {viewingOrcamentoPos && (
        <Modal
          isOpen={!!viewingOrcamentoPos}
          onClose={() => setViewingOrcamentoPos(null)}
          title={`Orçamento Nº ${viewingOrcamentoPos.numero || viewingOrcamentoPos.id?.slice(-6)}`}
          size="md"
          className="max-w-xl mx-auto rounded-2xl sm:rounded-3xl p-3 sm:p-4"
        >
          <div className="space-y-4 p-1">
            {/* Format toggle: Detalhado vs Simples (Recibo) */}
            <div className="bg-slate-900/80 p-1.5 rounded-xl border border-white/10 flex gap-1">
              <button
                type="button"
                onClick={() => setOrcamentoPosViewMode('detalhado')}
                className={cn(
                  "flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5",
                  orcamentoPosViewMode === 'detalhado'
                    ? "bg-primary-500 text-slate-950 shadow-md shadow-primary-500/20"
                    : "text-white/60 hover:text-white hover:bg-white/5"
                )}
              >
                <FileText size={14} />
                <span>Detalhado (A4 Completo)</span>
              </button>
              <button
                type="button"
                onClick={() => setOrcamentoPosViewMode('simples')}
                className={cn(
                  "flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5",
                  orcamentoPosViewMode === 'simples'
                    ? "bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20"
                    : "text-white/60 hover:text-white hover:bg-white/5"
                )}
              >
                <Receipt size={14} />
                <span>Simples (Estilo Recibo)</span>
              </button>
            </div>

            {/* Mode badge explanation */}
            <div className={cn(
              "px-3 py-2 rounded-xl text-[11px] border flex items-start gap-2",
              orcamentoPosViewMode === 'detalhado'
                ? "bg-primary-500/10 border-primary-500/30 text-primary-200"
                : "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
            )}>
              <div className="p-1 rounded bg-white/10 mt-0.5">
                {orcamentoPosViewMode === 'detalhado' ? <FileText size={12} /> : <Receipt size={12} />}
              </div>
              <div>
                <strong className="font-bold block">
                  {orcamentoPosViewMode === 'detalhado' ? 'Modelo Proposta Comercial (A4)' : 'Modelo Comprovante / Cupom (Recibo)'}
                </strong>
                <span className="text-white/70">
                  {orcamentoPosViewMode === 'detalhado'
                    ? 'Gera proposta completa em formato de folha comercial com prazos, termos, políticas de pagamento e assinatura.'
                    : 'Gera comprovante vertical idêntico a um recibo/cupom térmico de balcão (compacto para impressão rápida).'}
                </span>
              </div>
            </div>

            <div className="bg-slate-900/60 rounded-2xl border border-white/10 p-4 space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-white/40 font-bold uppercase">Cliente</span>
                <span className="text-white font-black">{viewingOrcamentoPos.customer_name || 'Cliente'}</span>
              </div>
              {(viewingOrcamentoPos.phone || viewingOrcamentoPos.customer_phone) && (
                <div className="flex justify-between text-xs">
                  <span className="text-white/40 font-bold uppercase">Telefone</span>
                  <span className="text-white font-black">{viewingOrcamentoPos.phone || viewingOrcamentoPos.customer_phone}</span>
                </div>
              )}
              <div className="flex justify-between text-xs pt-1 border-t border-white/5">
                <span className="text-white/40 font-bold uppercase">Itens</span>
                <span className="text-white font-black">{viewingOrcamentoPos.items?.length || 0}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-emerald-400 font-bold uppercase">Total</span>
                <span className="text-emerald-400 font-black">R$ {Number(viewingOrcamentoPos.total || 0).toFixed(2).replace('.', ',')}</span>
              </div>
            </div>

            <div className="space-y-1.5 max-h-36 overflow-y-auto custom-scrollbar">
              {(viewingOrcamentoPos.items || []).map((item: any, idx: number) => (
                <div key={idx} className="flex items-center justify-between px-3 py-2 bg-white/5 border border-white/5 rounded-lg text-xs">
                  <span className="text-white/70">{item.quantity}x {item.name?.toUpperCase()} {item.dimensions ? `(${item.dimensions})` : ''}</span>
                  <span className="text-white font-bold">R$ {(item.area ? item.price * item.area * item.quantity : item.price * item.quantity).toFixed(2).replace('.', ',')}</span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 pt-2">
              <Button variant="secondary" icon={Printer} onClick={() => handlePrintPosOrcamento(viewingOrcamentoPos, orcamentoPosViewMode)}>
                Imprimir {orcamentoPosViewMode === 'simples' ? 'Recibo' : 'A4'}
              </Button>
              <Button variant="secondary" icon={Download} onClick={() => handleDownloadPosOrcamentoPng(viewingOrcamentoPos, orcamentoPosViewMode)}>
                PNG {orcamentoPosViewMode === 'simples' ? 'Recibo' : 'A4'}
              </Button>
              <Button variant="secondary" icon={FileText} onClick={() => handleDownloadPosOrcamentoPdf(viewingOrcamentoPos, orcamentoPosViewMode)}>
                PDF {orcamentoPosViewMode === 'simples' ? 'Recibo' : 'A4'}
              </Button>
            </div>

            <div className="pt-2 border-t border-white/5">
              <Button
                variant="primary"
                className="w-full justify-center gap-2"
                onClick={() => {
                  if (viewingOrcamentoPos.items) {
                    setCart([...viewingOrcamentoPos.items]);
                  }
                  if (viewingOrcamentoPos.cliente_id) {
                    const found = customers.find(c => c.id === viewingOrcamentoPos.cliente_id);
                    if (found) setSelectedCustomer(found);
                    else setSelectedCustomer({ id: viewingOrcamentoPos.cliente_id, name: viewingOrcamentoPos.customer_name || 'Cliente' } as any);
                  }
                  setViewingOrcamentoPos(null);
                  setActiveTab('venda');
                }}
              >
                <ShoppingBag size={14} />
                <span>Iniciar Venda a partir deste Orçamento</span>
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
