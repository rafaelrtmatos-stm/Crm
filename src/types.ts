import { Timestamp } from 'firebase/firestore';

export interface MateriaPrima {
  id: string;
  companyId?: string;
  name: string;
  unit: string; // 'm' | 'un' | 'etiqueta' | string
  costPrice: number; // Custo unitário por metro linear ou por unidade (R$)
  valorBobina?: number; // Valor total pago pela bobina ou pacote (R$)
  tipoCalculoCusto?: 'bobina' | 'metro' | 'unidade'; // Modo de cálculo ('bobina' = valor da bobina / metros; 'metro' = direto por metro; 'unidade' = pacote / un)
  larguraMaterial?: number; // Largura do adesivo/rolo em metros (ex: 1.06, 1.22, 1.52m)
  comprimentoBobina?: number; // Metros lineares da bobina/rolo (ex: 50m, 100m)
  quantidadeEstoque?: number; // Quantidade de bobinas/unidades em estoque
  custoPorM2?: number; // Custo calculado por metro quadrado (R$/m²)
  notes?: string;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface MateriaPrimaConsumo {
  materiaPrimaId: string;
  name: string;
  unit: string;
  quantity: number; // quantidade consumida por unidade do produto/serviço
  costPrice: number; // custo unitário da matéria-prima
  larguraMaterial?: number; // Largura específica utilizada
  totalCost?: number; // quantity * costPrice
}

export interface Product {
  id: string;
  name: string;
  code?: string;
  price: number;
  costPrice?: number;
  stock?: number;
  category?: string;
  unitType?: 'unit' | 'm2' | 'etiqueta' | 'metro';
  tipoItem?: 'produto' | 'material' | 'servico' | 'acabamento' | 'composto';
  larguraRolo?: number;
  comprimentoRolo?: number;
  controlaEstoque?: boolean;
  valorMinimo?: number;
  materiasPrimas?: MateriaPrimaConsumo[];
  maquinaId?: string;
}

export interface SaleOrderItem {
  productId: string;
  name: string;
  price: number;
  quantity: number;
  dimensions?: string; // L x H
  area?: number;
  consumoEstoque?: number; // quantidade real baixada do estoque (m2 ou metro linear, dependendo do produto)
  descontoValor?: number; // desconto em R$ aplicado a esse item especifico (nao altera o preco cadastrado do produto)
  discountValue?: number;
  precoOriginal?: number; // preco antes do desconto, guardado para auditoria/exibicao
  observacao?: string; // observacao livre por item do carrinho
  category?: string; // categoria do produto/item (ex.: 'substrato')
  custoMaquinaPorMetro?: number; // custo operacional de máquina por metro linear (ex.: 5.98)
  materiasPrimasConsumidas?: MateriaPrimaConsumo[]; // calculo de consumo por item do pedido
  custoTotalMateriasPrimas?: number; // custo total das matérias-primas utilizadas
  maquinaId?: string;
}

export type CartItem = SaleOrderItem;

export interface ExtraCost {
  id: string;
  description: string; // ex: "Mão de obra", "Frete", "Aluguel de andaime", "Compra de material"
  amount: number;
  date?: string; // Data da despesa / compra / pagamento (YYYY-MM-DD ou ISO)
  colaboradorId?: string;
  origemItemIndex?: number;
}

export interface PaymentEntry {
  method: 'pix' | 'dinheiro' | 'cartao_debito' | 'cartao_credito' | 'transferencia' | 'boleto' | 'crediario';
  value: number;
  date: string;
  installments?: number;
  feePercent?: number;
  /** PIX: nome de quem pagou (lido do e-mail do banco, em maiúsculas). Só informativo — aparece em vermelho na nota e no recibo. */
  payerName?: string;
  /** PIX com desconto: valor da cobrança ANTES do desconto, desconto concedido e (em `value`) o valor efetivamente pago. */
  originalValue?: number;
  discount?: number;
  /** Como o desconto foi definido: percentual (discountInput = %) ou fixo (discountInput = R$). */
  discountType?: 'percentual' | 'fixo';
  discountInput?: number;
  /** true quando este pagamento quitou o saldo da nota (quitação à vista). */
  settlement?: boolean;
}

export interface SaleOrder {
  id: string;
  companyId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  cpfCnpj?: string; // opcional -- "CPF na nota", informado na hora de finalizar sem precisar de cadastro completo
  items: SaleOrderItem[];
  total: number;
  discountValue?: number;
  downPayment?: number;
  receivedValue?: number;
  paymentMethod?: 'dinheiro'|'pix'|'cartao_credito'|'cartao_debito'|'misto';
  payments?: PaymentEntry[];
  pendingPaymentMethod?: string;
  status: 'pending' | 'completed' | 'canceled';
  serviceStatus?: 'pedido_recebido' | 'aguardando_arte' | 'arte_em_desenvolvimento' | 'aguardando_aprovacao' | 'producao' | 'acabamento' | 'aguardando_retirada' | 'produto_entregue';
  /** Etapa do pedido (de pedido_recebido até produto_entregue). Independe de estar lançado para produção (serviceStatus). */
  etapaServico?: 'pedido_recebido' | 'aguardando_arte' | 'arte_em_desenvolvimento' | 'aguardando_aprovacao' | 'producao' | 'acabamento' | 'aguardando_retirada' | 'produto_entregue';
  statusHistory?: { status: string; changedAt: string }[];
  responsavel?: string;
  /** Nome de quem lançou a venda (usuário logado no PDV). Sai no canto inferior esquerdo da nota. */
  sellerName?: string;
  orcamentoId?: string;
  contratoId?: string;
  createdAt: string;
  updatedAt?: string;
  scheduledFor?: string;
  deletedAt?: string;
  observacoes?: string;
  servicoEtiqueta?: string; // etiqueta do serviço (vem do lead); aparece pro funcionário comissionado e é editável no Histórico de Vendas
  _pendingSync?: boolean; // venda feita offline, ainda so neste aparelho (fila de envio) -- nunca vai para o servidor
  extraCosts?: ExtraCost[]; // custos extras/diretos dessa nota especifica (mao de obra, frete, andaime, etc)
                             // -- somados ao custo de material pra formar o lucro liquido, visivel so pro Admin/autorizado; NUNCA aparece pro cliente
}

export type UserRole = 'admin' | 'gerente' | 'atendente' | 'caixa' | 'vendedor' | 'designer' | 'operador' | 'comissao';

export interface BaseEntity {
  id: string;
  createdAt: Timestamp | string;
  updatedAt: Timestamp | string;
  createdBy?: string;
  updatedBy?: string;
  companyId?: string;
  status?: string;
}

export interface Company extends BaseEntity {
  name: string;
  shortName?: string;
  slug: string;
  icon?: string;
  logoUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  cnpj?: string;
  address?: {
    line?: string;
    number?: string;
    neighborhood?: string;
    city?: string;
    state?: string;
    zipCode?: string;
  };
  phone?: string;
  email?: string;
  isActive: boolean;
  activeModules: string[]; // ['crm', 'messages', 'pos', 'real_estate', ...]
}

export interface ModuleCrudPermission {
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
}

export type ModulePermissions = Record<string, ModuleCrudPermission>;

export interface AppUser extends BaseEntity {
  name: string;
  email: string;
  password?: string;
  phone?: string;
  avatarUrl?: string;
  role: UserRole;
  isAdmin: boolean;
  isActive: boolean;
  lastLoginAt?: Timestamp | string;
  allowedCompanies?: string[]; // IDs of companies this user can access
  allowedTabs?: string[];      // IDs of tabs this user can access
  allowedPdvTabs?: string[];   // IDs das abas horizontais de dentro do PDV que esse usuario pode ver (Venda, Historico, Estoque, etc)
  allowedColaboradores?: string[]; // IDs de colaboradores (Financeiro → Funcionários) cujos cards este usuario pode ver, ALEM do card do funcionario anexado a conta dele; admin ve todos
  allowedFinanceiroTabs?: string[]; // IDs das sub-abas de dentro do Financeiro que esse usuario pode ver (funcionarios, materias_primas, maquinas, precificacao); ausente = todas
  allowedActions?: string[];   // Specific action permissions allowed
  modulePermissions?: ModulePermissions; // Permissoes granulares (ver/criar/editar/excluir) por modulo
  colaboradorId?: string;      // Se role === 'comissao', vincula esse usuario a um registro em "colaboradores" (area de Comissoes)
}

export interface Lead extends BaseEntity {
  rascunho?: boolean; // conversa aberta sem lead no banco (so existe na tela ate a 1a mensagem enviada)
  fullName: string;         // Nome Real/Documental -- nunca sobrescrito sozinho por mensagem recebida
  whatsappName?: string;    // Nome exatamente como veio do perfil/mensagem do WhatsApp (ou outro canal)
  contactName?: string;     // Nome como o atendente salvou na conversa/agenda
  firstName?: string;
  lastName?: string;
  phone: string;
  email?: string;
  cpfCnpj?: string;
  city?: string;
  state?: string;
  priority?: 'baixa' | 'media' | 'alta';
  responsibleUserId?: string;
  funnelId?: string;
  funnelStageId?: string;
  sourceType?: string;
  lastMessageText?: string;
  lastMessageDirection?: 'incoming' | 'outgoing' | 'resolved';
  // Horario ORIGINAL da ultima mensagem da conversa (recebida ou enviada) -- base da ordem da lista
  // de conversas (ver add_last_message_at_to_leads.sql). Nunca usar updatedAt pra ordenar conversas.
  lastMessageAt?: Timestamp | string;
  // Previa da lista de chats: SEMPRE a ultima mensagem do CLIENTE, nunca a ultima
  // que o atendente mandou (ver add_last_client_message.sql / App.tsx processIncomingMessage)
  lastClientMessageText?: string;
  lastClientMessageAt?: Timestamp | string;
  photoUrl?: string;
  estimatedValue?: number;
  orderSummary?: string;
  serviceName?: string;
  tags?: string[];
  tracking?: {
    orderSummary?: string;
    historicoServicos?: Array<{
      servico: string;
      valor?: number | null;
      concluidoEm?: string;
    }>;
    utmSource?: string;
    utmCampaign?: string;
    utmMedium?: string;
    utmContent?: string;
    utmTerm?: string;
    adId?: string;
    formId?: string;
    campaignName?: string;
    adName?: string;
  };
  capturedAt?: Timestamp | string;
  waitingSince?: Timestamp | string;
  lastInteractionAt?: Timestamp | string;
  // Usados pelo menu de opções do balão de Mensagens (ver MessagesSidebarPopup.tsx):
  // marcar como lida/não lida, silenciar notificações e arquivar em lote.
  unread?: boolean;
  muted?: boolean;
  archived?: boolean;
}

export interface Funnel extends BaseEntity {
  name: string;
  description?: string;
  color?: string;
  isDefault: boolean;
  isActive: boolean;
  order?: number;
  allowedUserIds?: string[]; // IDs of users who can access this funnel
  allowedCompanyIds?: string[]; // IDs of companies this funnel belongs to
  permissions?: {
    canEdit?: string[]; // user IDs
    canDelete?: string[]; // user IDs
  };
}

export interface FunnelStage extends BaseEntity {
  funnelId: string;
  name: string;
  order: number;
  color?: string;
  isInitial?: boolean;
  isFinal?: boolean;
  isLost?: boolean;
  isActive?: boolean;
  slaMinutes?: number;
  // Privacidade da etapa (configurações do funil): quem pode ver a etapa — e as conversas
  // dos leads nela (src/lib/permissoesEtapa.ts). Colunas visibilidade/allowed_users de funnel_stages.
  visibilidade?: 'todos' | 'admin_only' | 'restrito' | string;
  allowed_users?: string[];
  automations?: {
    createTask?: boolean;
    taskTitle?: string;
    sendMessage?: boolean;
    messageTemplateId?: string;
    assignToUserId?: string;
    requiredFields?: string[]; // list of property names missing in Lead
    regras?: import('./lib/regrasEtapa').RegraEtapa[]; // regras da etapa (api/_lib/regras-etapa.js)
  };
}

export type WidgetType = 'stat_card' | 'list' | 'table' | 'bar_chart' | 'line_chart' | 'pie_chart' | 'funnel_chart' | 'comparison' | 'summary';

export interface DashboardWidget extends BaseEntity {
  title: string;
  subtitle?: string;
  type: WidgetType;
  icon?: string;
  color?: string;
  size: 'sm' | 'md' | 'lg' | 'full';
  gridPos: { x: number, y: number, w: number, h: number };
  dataSource: {
    collection: string;
    filters: Record<string, any>;
    calculation?: 'count' | 'sum' | 'avg' | 'max' | 'min' | 'rate';
    targetField?: string;
    groupBy?: string;
  };
  period?: 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'inherit';
  displayMode?: 'numeric' | 'progress' | 'percentage';
  showComparison?: boolean;
  autoRefresh?: boolean;
  linkTo?: string; // Route to navigate on click
}

export interface DashboardLayout extends BaseEntity {
  name: string;
  userId?: string; // If specific to a user
  role?: UserRole; // If specific to a role
  isDefault?: boolean;
  theme?: {
    backgroundColor?: string;
    cardColor?: string;
    titleColor?: string;
    textColor?: string;
    borderRadius?: string;
    shadow?: string;
    spacing?: string;
    bgImage?: string;
    primaryColors: string[]; // Up to 5 colors
  };
  widgets: string[]; // IDs of DashboardWidget
}

export interface Conversation extends BaseEntity {
  leadId?: string;
  contactId?: string;
  channelAccountId: string;
  channelType: 'whatsapp' | 'instagram' | 'facebook' | 'email';
  assignedUserId?: string;
  subject?: string;
  lastMessageAt?: Timestamp | string;
  waitingSince?: Timestamp | string; // Start timestamp of client's unanswered message
  slaStatus?: 'ok' | 'attention' | 'late' | 'critical';
  priority?: 'baixa' | 'media' | 'alta';
  isClosed?: boolean;
}

export interface Message extends BaseEntity {
  conversationId: string;
  senderType: 'customer' | 'agent' | 'system' | 'bot';
  senderUserId?: string;
  contentType: 'text' | 'image' | 'audio' | 'video' | 'file' | 'location' | 'contact' | 'note';
  text?: string;
  mediaUrl?: string;
  fileName?: string;
  fileSize?: number;
  duration?: number; // for audio/video
  isInternalNote?: boolean;
  transcription?: {
    text: string;
    isAutomatic: boolean;
    isVisible: boolean;
  };
}

export interface SavedMessageTemplate extends BaseEntity {
  title: string;
  content: string;
  category: 'saudacao' | 'primeiro_atendimento' | 'cobranca' | 'pos_venda' | 'confirmacao' | 'reagendamento' | 'fechamento' | 'apresentacao_orcamento';
}

export interface RolePermission extends BaseEntity {
  role: UserRole;
  permissions: {
    canStartNote: boolean;
    canSendSavedMessage: boolean;
    canCreateCard: boolean;
    canAddTask: boolean;
    canStartPosSale: boolean;
    canMoveLead: boolean;
    canViewCustomerData: boolean;
    canViewAttachments: boolean;
    canTranscribeAudio: boolean;
    canDeleteInternalMessages: boolean;
    canEditSavedMessages: boolean;
  };
}

export interface CompanyConfig {
  razaoSocial: string;
  nomeFantasia?: string;
  cnpj: string;
  endereco: string;
  logoUrl?: string;
  phone?: string;
  email?: string;
  cidadeForo?: string;
}

export interface PdfCustomization {
  primaryColor: string; // default #dc2626 (red)
  secondaryColor: string; // default #000000 (black)
  backgroundColor: string; // default #ffffff (white)
  logoPosition: 'left' | 'center' | 'right';
  logoScale: number; // percentage (e.g., 100)
  fontFamily: 'sans' | 'mono' | 'serif' | 'display';
  headerText: string;
  footerText: string;
  showWatermark: boolean;
}

export interface MerchandiseItem {
  id: string;
  code?: string;
  description: string;
  costPrice: number; // Uso interno - NUNCA exibido para o cliente
  salePrice: number; // Valor unitário de venda
  stock: number; // Quantidade em estoque
  unit: 'un' | 'm' | 'm2'; // Unidade de venda (Unidade, Metro linear, Metro quadrado)
  quantity: number; // Quantidade vendida/orçada (ex: 3.5)
  totalPrice: number; // quantity * salePrice
  category?: string;
}

export interface SocialChannelTemplate {
  id: string;
  channel: 'whatsapp' | 'instagram' | 'facebook' | 'telegram';
  type: 'orcamento' | 'confirmacao_aceite' | 'pagamento_confirmado' | 'aviso_entrega';
  title: string;
  messageText: string;
}

export interface InventoryItem extends BaseEntity {
  name: string;
  code?: string;
  category?: 'substrato' | 'tinta' | 'acabamento' | 'diversos';
  unit: 'un' | 'kg' | 'm' | 'm2' | 'rolo' | 'litro' | 'etiqueta';
  salePrice: number;
  costPrice?: number;
  currentStock: number;
  minStock: number;
  isService: boolean;
  isActive: boolean;
  provider?: string;
  tipoItem?: 'produto' | 'material' | 'servico' | 'acabamento' | 'composto';
  controlaEstoque?: boolean;
  larguraRolo?: number;
  comprimentoRolo?: number;
  estoqueMaximo?: number;
  localizacao?: string;
  descricao?: string;
  valorMinimo?: number;
  materiasPrimas?: MateriaPrimaConsumo[];
  maquinaId?: string;
}

export interface PrintingService extends BaseEntity {
  clientId?: string;
  leadId?: string;
  serviceNumber: string;
  title: string;
  description?: string;
  amount: number;
  dueDate?: Timestamp | string;
  status: 'orcamento' | 'aguardando_aprovacao' | 'aprovado' | 'producao' | 'finalizacao' | 'pronto' | 'entregue';
}

export interface Payment extends BaseEntity {
  paymentType: 'pos_sale' | 'service';
  saleId?: string;
  serviceId?: string;
  amount: number;
  paymentMethod: 'dinheiro' | 'pix' | 'cartao_credito' | 'cartao_debito' | 'transferencia';
  paidAt?: Timestamp | string;
}

export interface CashRegister extends BaseEntity {
  operatorId: string;
  openedAt: Timestamp | string;
  closedAt?: Timestamp | string;
  openingBalance: number;
  expectedBalance?: number;
  actualBalance?: number;
  difference?: number;
  isOpen: boolean;
}

export interface Task extends BaseEntity {
  title: string;
  description?: string;
  assignedUserId?: string;
  dueAt?: Timestamp | string;
  completedAt?: Timestamp | string;
  priority?: 'baixa' | 'media' | 'alta';
  relatedType?: 'lead' | 'conversation' | 'sale' | 'service';
  relatedId?: string;
}

export interface MetaAdAccount extends BaseEntity {
  fbAccountId: string;
  name: string;
  currency: string;
  timezone: string;
  accountStatus: string;
  balance?: number;
  spendToday?: number;
  spendWeek?: number;
  spendMonth?: number;
}

export interface MetaCampaign extends BaseEntity {
  accountId: string;
  fbCampaignId: string;
  name: string;
  objective: string;
  status: string;
  budget?: number;
  budgetType: 'DAILY' | 'LIFETIME';
  buyingType?: string;
  startTime?: string;
  endTime?: string;
  results?: number;
  costPerResult?: number;
  reach?: number;
  impressions?: number;
  ctr?: number;
  cpc?: number;
  cpm?: number;
}

export interface MetaAdSet extends BaseEntity {
  campaignId: string;
  fbAdSetId: string;
  name: string;
  status: string;
  dailyBudget?: number;
  lifetimeBudget?: number;
  startTime?: string;
  endTime?: string;
  targeting?: {
    locations?: string[];
    ageMin?: number;
    ageMax?: number;
    genders?: number[];
    interests?: string[];
  };
  optimizationGoal?: string;
}

export interface ContractAcceptance {
  clientName: string;
  clientCpfCnpj: string;
  clientPhone: string;
  ipAddress: string;
  acceptedAt: string | Timestamp;
  contractHash: string;
  contractSnapshot: string;
  verificationCodeUsed: string;
  userAgent?: string;
  verificationMethod: 'whatsapp_sms_code';
}

export interface ServiceContract extends BaseEntity {
  budgetId?: string;
  companyId: string;
  clientName: string;
  clientCpfCnpj: string;
  clientPhone: string;
  clientEmail?: string;
  clientAddress?: string;
  serviceTitle: string;
  serviceDescription: string;
  totalAmount: number;
  downPaymentAmount: number;
  deliveryDays: number;
  contractText: string;
  contractHash: string;
  status: 'orcamento' | 'contrato_gerado' | 'codigo_enviado' | 'aceito' | 'entrada_paga' | 'cancelado';
  verificationCode?: string;
  codeSentAt?: string | Timestamp;
  acceptance?: ContractAcceptance;
  pixPaymentStatus?: 'pending' | 'paid';
  pixPaidAt?: string | Timestamp;
}

export interface MetaAd extends BaseEntity {
  adSetId: string;
  fbAdId: string;
  name: string;
  status: string;
  creative?: {
    title?: string;
    body?: string;
    imageUrl?: string;
    linkUrl?: string;
    callToAction?: string;
  };
  spend?: number;
  impressions?: number;
  clicks?: number;
  results?: number;
}

export interface OrcamentoPagamento {
  metodo: 'pix' | 'dinheiro' | 'cartao_debito' | 'cartao_credito' | 'cartao_parcelado' | 'transferencia' | 'boleto' | 'outra';
  metodoOutraLabel?: string;
  valor: number | '';
  parcelas?: number;
  valorParcela?: number;
  dataVencimento?: string;
  primeiroVencimento?: string;
  intervaloDias?: number;
}

export interface Orcamento {
  id: string;
  numero: string;
  documentType?: 'orcamento' | 'contrato';
  tipoOrcamento?: 'simples' | 'detalhado';
  clienteId?: string;
  customerName?: string;
  cpfCnpj?: string;
  phone?: string;
  address?: string;
  responsavel?: string;
  items: SaleOrderItem[];
  desconto: number;
  total: number;
  observacoes?: string;
  prazoProducao?: string;
  prazoDias?: number;
  prazoTipo?: 'uteis' | 'corridos';
  prazoGatilho?: 'aprovacao' | 'pagamento_entrada' | 'aprovacao_arte' | 'entrega_material' | 'personalizado';
  prazoDataPrevista?: string;
  formasPagamento?: OrcamentoPagamento[];
  politicaPagamento?: 'sem_entrada' | 'entrada_fixa' | 'entrada_percentual' | 'pagamento_integral' | 'entrada_restante_entrega' | 'entrada_parcelas';
  entradaObrigatoria?: boolean;
  pagamentoPosteriorAutorizado?: boolean;
  pagamentoPosteriorData?: string;
  pagamentoPosteriorDias?: number;
  pagamentoPosteriorCondicao?: string;
  pagamentoPosteriorResponsavel?: string;
  telefoneAlternativo?: string;
  multaPercentual?: number;
  jurosModo?: 'mensal' | 'diario';
  jurosPercentual?: number;
  diasTolerancia?: number;
  prazoPagamentoTexto?: string;
  condicaoEntregaTexto?: string;
  formaPagamentoTexto?: string;
  multaJurosTexto?: string;
  garantiaTexto?: string;
  politicaCancelamentoTexto?: string;
  entradaPercentual?: number;
  entradaValor?: number;
  validade?: string;
  status: 'rascunho' | 'enviado' | 'em_espera' | 'aprovado' | 'em_producao' | 'concluido' | 'recusado' | 'cancelado' | 'expirado' | 'encerrado';
  vendaId?: string;
  contratoId?: string;
  clausulasContratoTexto?: string;
  aprovadoEm?: string;
  aprovadoPor?: string;
  createdAt: string;
  deletedAt?: string;
}

export type ContratoStatus = 'rascunho' | 'aguardando_aceite' | 'aceito' | 'aguardando_assinatura_empresa' | 'aguardando_assinatura_cliente' | 'assinado' | 'em_execucao' | 'concluido' | 'cancelado' | 'encerrado';

export interface Contrato {
  id: string;
  numero: string;
  versao: number;
  contratoAnteriorId?: string;
  clienteId?: string;
  customerName: string;
  cpfCnpj?: string;
  phone?: string;
  address?: string;
  responsavel?: string;
  vendaId?: string;
  orcamentoId?: string;
  items: SaleOrderItem[];
  desconto: number;
  total: number;
  formaPagamentoTexto?: string;
  prazoTexto?: string;
  prazoDias?: number;
  prazoTipo?: 'uteis' | 'corridos';
  prazoGatilho?: 'aprovacao' | 'pagamento_entrada' | 'aprovacao_arte' | 'entrega_material' | 'personalizado';
  prazoDataPrevista?: string;
  formasPagamento?: OrcamentoPagamento[];
  politicaPagamento?: 'sem_entrada' | 'entrada_fixa' | 'entrada_percentual' | 'pagamento_integral' | 'entrada_restante_entrega' | 'entrada_parcelas';
  entradaObrigatoria?: boolean;
  entradaPercentual?: number;
  entradaValor?: number;
  pagamentoPosteriorAutorizado?: boolean;
  pagamentoPosteriorData?: string;
  pagamentoPosteriorDias?: number;
  pagamentoPosteriorCondicao?: string;
  pagamentoPosteriorResponsavel?: string;
  multaPercentual?: number;
  jurosModo?: 'mensal' | 'diario';
  jurosPercentual?: number;
  diasTolerancia?: number;
  prazoPagamentoTexto?: string;
  condicaoEntregaTexto?: string;
  multaJurosTexto?: string;
  garantiaTexto?: string;
  politicaCancelamentoTexto?: string;
  validade?: string;
  observacoes?: string;
  textoContrato?: string;
  status: ContratoStatus;
  rg?: string;
  signedAt?: string;
  signerIp?: string;
  signerLocation?: string;
  signerUserAgent?: string;
  documentHash?: string;
  signatureMethod?: string;
  contratanteSignatureId?: string; // ID exclusivo da assinatura do CONTRATANTE (carimbo digital)
  empresaSignedAt?: string;
  empresaSignedBy?: string;
  empresaUserAgent?: string;
  contratadoSignatureId?: string; // ID exclusivo da assinatura do CONTRATADO(A) (carimbo digital)
  pdfUrl?: string;
  serviceStatus?: string;
  createdAt: string;
  updatedAt?: string;
  deletedAt?: string;
}

export interface ModoImpressaoConfig {
  id: string;
  nome: string;
  resolucaoDpi?: string; // ex: 720x720, 1440x1440
  passes?: number; // ex: 4, 6, 8, 12 passes
  velocidadeM2H: number; // m²/h
  consumoTintaMlM2?: number; // ml/m²
  descricao?: string;
  // Cálculo de velocidade da cabeça salvo no modo de impressão
  velocidadeCabecaMmS?: number; // ex: 301, 330, 400 mm/s
  tempo10m2Minutos?: number; // Tempo calculado para 10 m² em minutos
  tempo10m2Formatado?: string; // ex: "04h25min"
  perfilTipo?: 'standard' | 'high_quality' | 'high_speed';
  ignorarPredefinicoes?: boolean;
}

export interface Maquina {
  id: string;
  companyId?: string;
  nome: string;
  ativa: boolean;
  tipo?: 'impressao' | 'corte' | 'laser' | 'router' | 'prensa' | 'acabamento' | 'outra';
  categoriaProduto?: string; // Categoria de produto atendida por esta maquina (ex: "SUBSTRATO"), usada para
                              // derivar automaticamente o custo de maquina por metro linear no calculo de lucro (src/lib/lucro.ts)

  // DIMENSÕES FÍSICAS & ÁREA ÚTIL
  larguraMaximaM?: number; // Largura máxima / Boca da máquina em metros (ex: 1.60m, 3.20m, 1.80m)
  alturaMaximaM?: number; // Altura / Comprimento máximo da mesa em metros (ex: 2.50m, 3.00m ou 0 para rolo)
  areaMesaM2?: number; // Área útil da mesa em m²

  // DADOS DA MÁQUINA
  valorMaquina: number; // R$
  vidaUtilAnos: number; // Anos
  horasUsoMes: number; // Horas de uso por mês
  manutencaoAnual: number; // R$ Manutenção anual
  potenciaKw: number; // Potência em kW
  velocidadeProducaoM2H: number; // Velocidade de produção em m²/h (calculada a partir do modo/velocidade de cabeça, quando informados)
  tempoSetupMin?: number; // Tempo fixo padrão de setup / aquecimento / RIP (minutos)

  // MODO DE IMPRESSÃO (RIP) — usado para calcular velocidadeProducaoM2H automaticamente
  modoImpressao?: 'standard' | 'highspeed' | 'qualidade' | 'rascunho' | 'personalizado'; // Standard ou High Speed ou modo selecionado
  velocidadeCabecaMmS?: number; // Velocidade de cabeça em mm/s, de 250 a 761 — afeta o tempo proporcionalmente
  modosImpressaoList?: ModoImpressaoConfig[]; // Modos de impressão configurados para a máquina

  // TEMPOS DE REFERÊNCIA PRÉ-DEFINIDOS PARA 10 M² (High Speed, Standard, High Quality)
  tempo10m2HighSpeed?: number; // Tempo pré-definido em minutos para 10 m² no perfil High Speed (padrão RIP: 132 min a 400 mm/s)
  tempo10m2Standard?: number;  // Tempo pré-definido em minutos para 10 m² no perfil Standard (padrão RIP: 265 min a 400 mm/s)
  tempo10m2HighQuality?: number; // Tempo pré-definido em minutos para 10 m² no perfil High Quality (padrão RIP: 527 min a 400 mm/s)

  // CALIBRAÇÃO REAL (opcional, por máquina) — medida com jobs reais no RIP.
  // Modelo Standard: tempo(min) para uma área de REFERENCIA_AREA_CALIBRACAO_M2 = calibSetupMin + calibKMms / velocidadeCabecaMmS
  calibSetupMin?: number; // Tempo fixo de setup/overhead (min)
  calibKMms?: number; // Constante de escala do modelo tempo = calibSetupMin + calibKMms / velocidadeCabecaMmS
  velocidadeHispeedM2H?: number; // Velocidade real medida no modo High Speed (m²/h), específica da máquina

  // TINTA
  tintaQuantidadeMl: number; // Quantidade do frasco/galão de tinta (ml)
  tintaValor: number; // Valor da tinta (R$)
  tintaConsumoMlM2: number; // Consumo de tinta (ml/m²)

  // CABEÇA DE IMPRESSÃO
  cabecaValor: number; // Valor da cabeça de impressão (R$)
  cabecaVidaUtilHoras: number; // Vida útil da cabeça (horas)

  tarifaKwh?: number; // Tarifa de energia (R$/kWh, opcional)
  observacoes?: string;
  createdAt?: string;
  updatedAt?: string;
}

import {
  PerfilImpressao,
  VELOCIDADE_CABECA_MIN_MMS,
  VELOCIDADE_CABECA_MAX_MMS,
  VELOCIDADE_CABECA_PADRAO_MMS,
  AREA_REFERENCIA_M2,
  obterTempo10M2PorVelocidade,
  calcularTempoImpressao,
  normalizarPerfilImpressao
} from './lib/calculoTempoImpressao';

export {
  VELOCIDADE_CABECA_MIN_MMS,
  VELOCIDADE_CABECA_MAX_MMS,
  VELOCIDADE_CABECA_PADRAO_MMS,
  AREA_REFERENCIA_M2
};

export const REFERENCIA_AREA_CALIBRACAO_M2 = AREA_REFERENCIA_M2;

// Calcula a velocidade de produção (m²/h) a partir do modo de impressão e da velocidade de cabeça (mm/s)
// Baseado no tempo para 10 m²: v(m²/h) = 10 / (tempo10m2 / 60)
export function calcularVelocidadeProducaoM2H(
  modoImpressao: Maquina['modoImpressao'],
  velocidadeCabecaMmS?: number,
  maquina?: Partial<Maquina> | null
): number {
  const p = normalizarPerfilImpressao(modoImpressao);
  const vel = Math.min(
    Math.max(Number(velocidadeCabecaMmS) || Number(maquina?.velocidadeCabecaMmS) || VELOCIDADE_CABECA_PADRAO_MMS, VELOCIDADE_CABECA_MIN_MMS),
    VELOCIDADE_CABECA_MAX_MMS
  );

  let tabelaCustom: any = undefined;
  if (maquina && (maquina.tempo10m2HighSpeed || maquina.tempo10m2Standard || maquina.tempo10m2HighQuality)) {
    tabelaCustom = construirTabelaCalibracaoCustomizada(maquina);
  }

  const tempo10m2 = obterTempo10M2PorVelocidade(p, vel, tabelaCustom);
  if (tempo10m2 <= 0) return 10;
  return Math.max(0.1, Math.round((10 / (tempo10m2 / 60)) * 100) / 100);
}

// Constrói tabela customizada escalada proporcionalmente caso a máquina tenha tempos próprios configurados
function construirTabelaCalibracaoCustomizada(maquina: Partial<Maquina>) {
  const res: any = {};
  if (Number(maquina.tempo10m2HighSpeed) > 0) {
    const ratio = Number(maquina.tempo10m2HighSpeed) / 132;
    res.high_speed = [
      { velocidade: 250, tempo10m2: Math.round(217 * ratio) },
      { velocidade: 300, tempo10m2: Math.round(179 * ratio) },
      { velocidade: 350, tempo10m2: Math.round(153 * ratio) },
      { velocidade: 400, tempo10m2: Math.round(132 * ratio) },
      { velocidade: 500, tempo10m2: Math.round(100 * ratio) },
      { velocidade: 600, tempo10m2: Math.round(85 * ratio) },
      { velocidade: 700, tempo10m2: Math.round(74 * ratio) },
      { velocidade: 761, tempo10m2: Math.round(69 * ratio) },
    ];
  }
  if (Number(maquina.tempo10m2Standard) > 0) {
    const ratio = Number(maquina.tempo10m2Standard) / 265;
    res.standard = [
      { velocidade: 250, tempo10m2: Math.round(435 * ratio) },
      { velocidade: 300, tempo10m2: Math.round(360 * ratio) },
      { velocidade: 350, tempo10m2: Math.round(308 * ratio) },
      { velocidade: 400, tempo10m2: Math.round(265 * ratio) },
      { velocidade: 500, tempo10m2: Math.round(200 * ratio) },
      { velocidade: 600, tempo10m2: Math.round(170 * ratio) },
      { velocidade: 700, tempo10m2: Math.round(148 * ratio) },
      { velocidade: 761, tempo10m2: Math.round(138 * ratio) },
    ];
  }
  if (Number(maquina.tempo10m2HighQuality) > 0) {
    const ratio = Number(maquina.tempo10m2HighQuality) / 527;
    res.high_quality = [
      { velocidade: 250, tempo10m2: Math.round(865 * ratio) },
      { velocidade: 300, tempo10m2: Math.round(716 * ratio) },
      { velocidade: 350, tempo10m2: Math.round(612 * ratio) },
      { velocidade: 400, tempo10m2: Math.round(527 * ratio) },
      { velocidade: 500, tempo10m2: Math.round(398 * ratio) },
      { velocidade: 600, tempo10m2: Math.round(338 * ratio) },
      { velocidade: 700, tempo10m2: Math.round(294 * ratio) },
      { velocidade: 761, tempo10m2: Math.round(274 * ratio) },
    ];
  }
  return res;
}

// Velocidade marginal de produção (m²/h), ignorando o setup fixo — usada para custo/m² (Máquinas).
export function calcularVelocidadeMarginalM2H(
  modoImpressao: Maquina['modoImpressao'],
  velocidadeCabecaMmS: number | undefined,
  calibKMms?: number | '' | null,
  velocidadeHispeedM2H?: number | '' | null,
  maquina?: Partial<Maquina> | null
): number {
  if (modoImpressao === 'highspeed' && Number(velocidadeHispeedM2H) > 0) {
    return Number(velocidadeHispeedM2H);
  }
  return calcularVelocidadeProducaoM2H(modoImpressao, velocidadeCabecaMmS, maquina);
}

// Calcula o tempo de produção (minutos) para uma área (m²), no modo e velocidade de cabeça informados.
// Aplica a regra oficial: TEMPO FINAL = TEMPO PARA 10 M² × (ÁREA DO SERVIÇO ÷ 10)
export function calcularTempoProducaoMinutos(
  maquina: Partial<Maquina> | null | undefined,
  areaM2: number,
  modoImpressao: Maquina['modoImpressao'],
  velocidadeCabecaMmS?: number
): number {
  if (!maquina || areaM2 <= 0) return 0;

  const perfil = normalizarPerfilImpressao(modoImpressao);
  const vel = Math.min(
    Math.max(Number(velocidadeCabecaMmS) || Number(maquina.velocidadeCabecaMmS) || VELOCIDADE_CABECA_PADRAO_MMS, VELOCIDADE_CABECA_MIN_MMS),
    VELOCIDADE_CABECA_MAX_MMS
  );

  let tabelaCustom: any = undefined;
  if (maquina.tempo10m2HighSpeed || maquina.tempo10m2Standard || maquina.tempo10m2HighQuality) {
    tabelaCustom = construirTabelaCalibracaoCustomizada(maquina);
  }

  const res = calcularTempoImpressao(areaM2, vel, perfil, tabelaCustom);
  return res.tempoFinalMinutos;
}

export interface MaquinaCalculos {
  depreciacaoHora: number;
  manutencaoHora: number;
  cabecaHora: number;
  energiaHora: number;
  custoTintaM2: number;
  custoOperacionalM2: number; // Custo Operacional da Máquina por m² (SEPARADO da tinta: Deprec.+Manut.+Cabeça+Energia)
  custoTotalMaquinaHora: number;
  custoTotalMaquinaM2: number; // Total incluindo a tinta por m²
  tempoProduzir1M2Minutos: number;
  tempoProduzir1M2Horas: number;
}

export function calcularCustosMaquina(maquina: Partial<Maquina>, tarifaKwh = 0.98): MaquinaCalculos {
  const valorMaquina = Number(maquina.valorMaquina) || 0;
  const vidaUtilAnos = Number(maquina.vidaUtilAnos) || 0;
  const horasUsoMes = Number(maquina.horasUsoMes) || 0;
  const manutencaoAnual = Number(maquina.manutencaoAnual) || 0;
  const potenciaKw = Number(maquina.potenciaKw) || 0;
  const velocidadeProducaoM2H = Number(maquina.velocidadeProducaoM2H) || 0;

  const tintaQuantidadeMl = Number(maquina.tintaQuantidadeMl) || 0;
  const tintaValor = Number(maquina.tintaValor) || 0;
  const tintaConsumoMlM2 = Number(maquina.tintaConsumoMlM2) || 0;

  const cabecaValor = Number(maquina.cabecaValor) || 0;
  const cabecaVidaUtilHoras = Number(maquina.cabecaVidaUtilHoras) || 0;
  const tarifa = Number(maquina.tarifaKwh) > 0 ? Number(maquina.tarifaKwh) : tarifaKwh;

  // 1. Depreciação/h: Valor da máquina / (Vida útil em anos * 12 meses * Horas de uso por mês)
  const totalHorasVidaUtil = vidaUtilAnos * 12 * horasUsoMes;
  const depreciacaoHora = totalHorasVidaUtil > 0 ? valorMaquina / totalHorasVidaUtil : 0;

  // 2. Manutenção/h: Manutenção anual / (12 meses * Horas de uso por mês)
  const totalHorasAno = 12 * horasUsoMes;
  const manutencaoHora = totalHorasAno > 0 ? manutencaoAnual / totalHorasAno : 0;

  // 3. Cabeça de Impressão/h: Valor da cabeça / Vida útil da cabeça em horas
  const cabecaHora = cabecaVidaUtilHoras > 0 ? cabecaValor / cabecaVidaUtilHoras : 0;

  // 4. Energia/h: Potência (kW) * Tarifa de energia (R$/kWh)
  const energiaHora = potenciaKw * tarifa;

  // 5. Custo da tinta/m²: Consumo de tinta (ml/m²) * (Valor da tinta / Quantidade de tinta em ml)
  const custoPorMlTinta = tintaQuantidadeMl > 0 ? tintaValor / tintaQuantidadeMl : 0;
  const custoTintaM2 = tintaConsumoMlM2 * custoPorMlTinta;

  // 6. Custo total da máquina/h: Depreciação/h + Manutenção/h + Cabeça/h + Energia/h
  const custoTotalMaquinaHora = depreciacaoHora + manutencaoHora + cabecaHora + energiaHora;

  // 7. Tempo para produzir 1 m²: 1 / Velocidade (m²/h) em horas (ou 60 / Velocidade em minutos)
  const tempoProduzir1M2Horas = velocidadeProducaoM2H > 0 ? 1 / velocidadeProducaoM2H : 0;
  const tempoProduzir1M2Minutos = velocidadeProducaoM2H > 0 ? 60 / velocidadeProducaoM2H : 0;

  // 8. Custo total da máquina/m²: (Custo total da máquina/h / Velocidade m²/h) + Custo da tinta/m²
  const custoOperacionalM2 = velocidadeProducaoM2H > 0 ? custoTotalMaquinaHora / velocidadeProducaoM2H : 0;
  const custoTotalMaquinaM2 = custoOperacionalM2 + custoTintaM2;

  return {
    depreciacaoHora,
    manutencaoHora,
    cabecaHora,
    energiaHora,
    custoTintaM2,
    custoOperacionalM2,
    custoTotalMaquinaHora,
    custoTotalMaquinaM2,
    tempoProduzir1M2Minutos,
    tempoProduzir1M2Horas
  };
}

