import { createContext, useContext } from 'react';
import { Company, AppUser, SaleOrder } from './types';
import type { NotificacaoPendente } from './components/NotificacaoPendenteBanner';
import type { PagamentoRecebido } from './lib/pagamentoRecebido';

export type MainTab = 
  | 'dashboard' 
  | 'crm' 
  | 'messages' 
  | 'pos' 
  | 'contacts' 
  | 'services' 
  | 'production' 
  | 'settings' 
  | 'comissoes' 
  | 'robozinho_rafa'
  | 'clientes_espera'
  | 'inventory'
  | 'agenda'
  | 'ponto';

export interface AppContextType {
  user: AppUser | null;
  companies: Company[];
  currentCompany: Company | null;
  setCurrentCompany: (company: Company) => void;
  activeTab: MainTab;
  setActiveTab: (tab: MainTab) => void;
  isSidebarOpen: boolean;
  setIsSidebarOpen: (open: boolean) => void;
  pendingOrders: SaleOrder[];
  addPendingOrder: (order: SaleOrder) => void;
  isRegisterOpen: boolean;
  setIsRegisterOpen: (open: boolean) => void;
  prefilledCustomer: { id?: string; name: string; phone: string; leadId?: string; leadData?: any } | null;
  setPrefilledCustomer: (customer: { id?: string; name: string; phone: string; leadId?: string; leadData?: any } | null) => void;
  pendingWhatsAppShare: { leadId: string; prefillMessage: string; rascunho?: { phone: string; nome: string } } | null;
  setPendingWhatsAppShare: (v: { leadId: string; prefillMessage: string; rascunho?: { phone: string; nome: string } } | null) => void;
  openWhatsAppChat: (phone: string, name: string, prefillMessage?: string) => Promise<void>;
  criarLeadDoRascunho: (phone: string, nome: string) => Promise<string>;
  pendingReceiptOpenId: string | null;
  setPendingReceiptOpenId: (id: string | null) => void;
  pendingReceiptReturnTab?: string | null;
  pendingHistoryClientFilter: { clienteId: string; clienteName: string } | null;
  setPendingHistoryClientFilter: (v: { clienteId: string; clienteName: string } | null) => void;
  pendingHistoryProductSearch: string | null;
  setPendingHistoryProductSearch: (v: string | null) => void;
  pendingReceivablesFilter: boolean;
  setPendingReceivablesFilter: (v: boolean) => void;
  pendingQuitadasFilter: { active: boolean; dateFrom?: string; dateTo?: string } | null;
  setPendingQuitadasFilter: (v: { active: boolean; dateFrom?: string; dateTo?: string } | null) => void;
  pendingGoToHistorico: boolean;
  setPendingGoToHistorico: (v: boolean) => void;
  pendingGoToServicos: boolean;
  setPendingGoToServicos: (v: boolean) => void;
  pendingOpenContratoId: string | null;
  setPendingOpenContratoId: (id: string | null) => void;
  pendingOpenOrcamentoId: string | null;
  setPendingOpenOrcamentoId: (id: string | null) => void;
  // Historico da materia-prima -> abre uma nota especifica no PDV, na aba Historico ou Servicos (a nota fica aberta
  // por cima e, ao fechar, o usuario continua no PDV).
  pendingOpenNotaNoPdv: { saleId: string; aba: 'historico' | 'servicos' } | null;
  setPendingOpenNotaNoPdv: (v: { saleId: string; aba: 'historico' | 'servicos' } | null) => void;
  pendingOpenLeadId: string | null;
  setPendingOpenLeadId: (id: string | null) => void;
  pendingReceiptAttachment: { file: File; previewUrl: string; caption: string; phone?: string; leadId?: string; pixCobranca?: { saleId: string; companyId: string; valorCentavos: number; copiaECola: string; expiraEm: string; descontoCentavos?: number; descontoTipo?: 'percentual' | 'fixo'; descontoValor?: number } } | null;
  setPendingReceiptAttachment: (v: { file: File; previewUrl: string; caption: string; phone?: string; leadId?: string; pixCobranca?: { saleId: string; companyId: string; valorCentavos: number; copiaECola: string; expiraEm: string; descontoCentavos?: number; descontoTipo?: 'percentual' | 'fixo'; descontoValor?: number } } | null) => void;
  // Mensagem exata que gerou a notificacao clicada: o ChatPanel rola ate ela e a destaca.
  pendingOpenMessageId: string | null;
  setPendingOpenMessageId: (id: string | null) => void;
  // Notificacoes PENDENTES (agrupadas por cliente/grupo, ja filtradas pela permissao do usuario) e
  // a acao de abrir a conversa na mensagem que gerou a notificacao. Abrir NAO resolve.
  notificacoesPendentes: NotificacaoPendente[];
  abrirNotificacao: (n: NotificacaoPendente) => void;
  // Pagamentos recebidos por LINK de pagamento (uma notificacao por pagamento confirmado, tabela crm_payment_notifications).
  // Fica FORA de notificacoesPendentes de proposito: aquela lista e de conversas e alimenta o lembrete de 5 em 5 minutos.
  // Abrir leva direto a nota do pedido no PDV e marca como visualizada (continua no historico).
  pagamentosRecebidos: PagamentoRecebido[];
  abrirPagamentoRecebido: (p: PagamentoRecebido) => void;
  marcarPagamentosVisualizados: (ids?: string[]) => void;
  simulatedUserId: string | null;
  setSimulatedUserId: (id: string | null) => void;
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;
  logout: () => void;
  logoLightUrl: string | null;
  logoDarkUrl: string | null;
}

export const AppContext = createContext<AppContextType | undefined>(undefined);

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
};
