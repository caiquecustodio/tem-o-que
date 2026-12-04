import type {
  DashboardSummary,
  Employee,
  EmployeeStatement,
  LoyaltyProgress,
  LoyaltySettings,
  Order,
  Payment,
  PeriodClosure,
  PeriodReport,
  PixKeyType,
  PriceHistoryEntry,
  ProfitReport,
  ProductionRow,
  Product,
  ReservationOffer,
  Sale,
  StockMovement,
  StoreSettings,
  StoreType,
} from '../types';

import type { LoyaltyProgressMap } from '../utils/loyalty';

export interface StoreInfo { id: number; slug: string; store_name: string; username: string; store_type: StoreType; created_at: string }

export function getStorePathPrefix() {
  return window.location.pathname.match(/^\/s\/([a-z0-9-]+)/)?.[0] ?? '';
}

export function getStoreSlugFromPath() {
  return window.location.pathname.match(/^\/s\/([a-z0-9-]+)/)?.[1] ?? 'marlene';
}

export function apiUrl(path: string) {
  return `${getStorePathPrefix()}${path.startsWith('/api/') ? path : `/api${path.startsWith('/') ? path : `/${path}`}`}`;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export interface BootstrapData {
  version: number | null;
  summary: DashboardSummary;
  products: Product[];
  employees: Employee[];
  sales: Sale[];
  settings: StoreSettings | null;
  loyalty: LoyaltySettings | null;
  loyaltyProgress: LoyaltyProgressMap | null;
}
export type BootstrapResponse = BootstrapData | { unchanged: true; version: number | null };

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const targetUrl = url.startsWith('/api/') ? apiUrl(url) : url;
  const res = await fetch(targetUrl, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError((data as { error?: string }).error || `Erro na requisição (${res.status})`, res.status);
  }
  return data as T;
}

export type LoyaltyRedeemPayload = { product_id?: number | null; quantity?: number; cover_cents?: number | null; payment_status?: 'paid' | 'pending'; note?: string };

export const api = {
  getProfitReport: (startDate: string, endDate: string, useCurrentCost: boolean) =>
    request<ProfitReport>(`/api/profit-report?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}${useCurrentCost ? '&useCurrentCost=1' : ''}`),
  getOffers: () => request<ReservationOffer[]>('/api/offers'),
  createOffer: (payload: { product_id: number; service_date?: string | null; limit_qty?: number | null; closes_at?: string | null }) =>
    request<ReservationOffer>('/api/offers', { method: 'POST', body: JSON.stringify(payload) }),
  updateOffer: (id: number, payload: Partial<{ status: 'open' | 'closed'; limit_qty: number | null; service_date: string | null; closes_at: string | null }>) =>
    request<ReservationOffer>(`/api/offers/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteOffer: (id: number) => request<{ deleted: boolean }>(`/api/offers/${id}`, { method: 'DELETE' }),
  getOrders: () => request<Order[]>('/api/orders'),
  orderAction: (id: number, action: 'approve' | 'reject' | 'deliver' | 'confirm-payment', payload: { confirm_payment?: boolean } = {}) =>
    request<Order>(`/api/orders/${id}/${action}`, { method: 'POST', body: JSON.stringify(payload) }),
  getProductionSheet: (date?: string) => request<ProductionRow[]>(date ? `/api/production-sheet?date=${encodeURIComponent(date)}` : '/api/production-sheet'),
  getBootstrap: (since: number | null) => request<BootstrapResponse>(since === null ? '/api/bootstrap' : `/api/bootstrap?since=${since}`),
  getStoreInfo: () => request<StoreInfo>('/api/store-info'),
  getCustomers: () => request<Employee[]>('/api/customers'),
  createCustomer: (name: string) => request<Employee>('/api/customers', { method: 'POST', body: JSON.stringify({ name }) }),
  getPendingSales: () => request<Sale[]>('/api/pending-sales'),
  settleSale: (id: number) => request<Sale>(`/api/sales/${id}/settle`, { method: 'POST' }),
  changePassword: (payload: { current_password: string; new_password: string; confirm_password: string }) =>
    request<{ updated: boolean }>('/api/auth/password', { method: 'POST', body: JSON.stringify(payload) }),
  getDashboard: () => request<DashboardSummary>('/api/dashboard'),

  getProducts: () => request<Product[]>('/api/products'),
  createProduct: (payload: {
    name: string;
    description: string;
    category: string;
    image_url: string;
    price_cents: number;
    cost_cents?: number | null;
    stock: number;
    min_stock: number;
    available: number;
  }) => request<Product>('/api/products', { method: 'POST', body: JSON.stringify(payload) }),
  updateProduct: (
    id: number,
    payload: {
      name: string;
      description: string;
      category: string;
      image_url: string;
      price_cents: number;
      cost_cents?: number | null;
      min_stock: number;
      available: number;
      price_reason?: string;
      /** Reescreve o custo congelado das vendas já feitas deste produto. */
      apply_cost_to_past_sales?: boolean;
    }
  ) => request<Product>(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteProduct: (id: number) => request<{ deleted: boolean }>(`/api/products/${id}`, { method: 'DELETE' }),
  getPriceHistory: (productId?: number) =>
    request<PriceHistoryEntry[]>(productId ? `/api/price-history?productId=${productId}` : '/api/price-history'),

  adjustStock: (
    productId: number,
    payload: { type: 'entry' | 'adjustment'; quantity?: number; new_stock?: number; reason: string; unit_cost_cents?: number | null }
  ) => request<Product>(`/api/products/${productId}/stock`, { method: 'POST', body: JSON.stringify(payload) }),
  getStockMovements: () => request<StockMovement[]>('/api/stock-movements'),

  getEmployees: () => request<Employee[]>('/api/employees'),
  createEmployee: (payload: { name: string; code?: string; department: string; phone: string; email: string; pin?: string }) =>
    request<Employee>('/api/employees', { method: 'POST', body: JSON.stringify(payload) }),
  updateEmployee: (
    id: number,
    payload: { name: string; code: string; department: string; phone: string; email: string; active: number }
  ) => request<Employee>(`/api/employees/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  getEmployeeStatement: (id: number) => request<EmployeeStatement>(`/api/employees/${id}/statement`),

  getSales: () => request<Sale[]>('/api/sales'),
  createSale: (payload: {
    employee_id: number;
    items: Array<{ product_id: number; quantity: number }>;
    notes?: string;
    created_by?: string;
    payment_status?: 'paid' | 'pending';
  }) => request<Sale>('/api/sales', { method: 'POST', body: JSON.stringify(payload) }),
  cancelSale: (id: number, reason: string) =>
    request<Sale>(`/api/sales/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
  editSale: (
    id: number,
    payload: {
      employee_id: number;
      items: Array<{ product_id: number; quantity: number; unit_price_cents: number }>;
      payment_status: 'paid' | 'pending';
    }
  ) => request<Sale>(`/api/sales/${id}/edit`, { method: 'POST', body: JSON.stringify(payload) }),
  correctSale: (
    id: number,
    payload: {
      employee_id: number;
      items: Array<{ product_id: number; quantity: number }>;
      notes?: string;
      reason: string;
    }
  ) => request<Sale>(`/api/sales/${id}/correct`, { method: 'POST', body: JSON.stringify(payload) }),

  getPayments: () => request<Payment[]>('/api/payments'),
  createPayment: (payload: {
    employee_id: number;
    amount_cents: number;
    method: string;
    received_by?: string;
    notes?: string;
  }) => request<Payment>('/api/payments', { method: 'POST', body: JSON.stringify(payload) }),

  getReports: (startDate: string, endDate: string) =>
    request<PeriodReport>(`/api/reports?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`),
  createClosure: (payload: { period_label: string; start_date: string; end_date: string; notes?: string }) =>
    request<PeriodClosure>('/api/closures', { method: 'POST', body: JSON.stringify(payload) }),

  getSettings: () => request<StoreSettings>('/api/settings'),
  getLoyaltySettings: () => request<LoyaltySettings>('/api/loyalty/settings'),
  updateLoyaltySettings: (payload: Pick<LoyaltySettings, 'enabled' | 'card_title' | 'card_message' | 'card_color' | 'threshold_cents' | 'reward_label'>) =>
    request<LoyaltySettings>('/api/loyalty/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  getLoyaltyProgress: (employeeId: number) => request<LoyaltyProgress>(`/api/loyalty/cards/${employeeId}`),
  adjustLoyaltyCredit: (employeeId: number, payload: { amount_cents: number; note: string }) =>
    request<LoyaltyProgress>('/api/loyalty/adjust', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, ...payload }) }),
  redeemLoyaltyReward: (employeeId: number, payload: LoyaltyRedeemPayload) =>
    request<LoyaltyProgress>('/api/loyalty/redeem', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, ...payload }) }),
  updateSettings: (payload: {
    store_name: string;
    logo_data_url: string;
    pix_key: string;
    pix_key_type: PixKeyType;
    pix_beneficiary_name: string;
    pix_city: string;
    billing_message_template: string;
    brand_primary_color: string;
    brand_secondary_color: string;
    whatsapp_phone?: string;
  }) => request<StoreSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
};
