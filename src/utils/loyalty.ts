/**
 * Regra única do progresso de fidelidade, usada pelo Worker (dados do servidor) e pelo app
 * (vendas na fila e prévia do carrinho). Sem dependências de navegador.
 */
import type { LoyaltyProgress, LoyaltySettings } from '../types';

export interface LoyaltyTotals {
  purchases: number;
  amountCents: number;
  productUnits: number;
  redeemed: number;
  productName: string;
}

export interface LoyaltyPurchase {
  totalCents: number;
  items: Array<{ product_id: number; quantity: number }>;
}

export type LoyaltyProgressMap = Record<number, LoyaltyProgress>;

export function buildLoyaltyProgress(config: LoyaltySettings, totals: LoyaltyTotals): LoyaltyProgress {
  const base = {
    total_purchases: totals.purchases, total_product_units: 0, total_cents: 0,
    rewards: 0, redeemed: 0, available: 0, credits: 0, product_name: '', reward_label: '',
  };
  if (config.mode === 'value') {
    const target = Math.max(1, Number(config.threshold_cents ?? 7000));
    const rewards = Math.floor(totals.amountCents / target);
    return {
      ...base, mode: 'value', target, rewards, total_cents: totals.amountCents, progress: totals.amountCents % target,
      redeemed: totals.redeemed, available: Math.max(0, rewards - totals.redeemed), reward_label: String(config.reward_label ?? '1 lanche'),
    };
  }
  if (config.mode === 'general') {
    const target = Math.max(1, Number(config.purchase_threshold));
    return { ...base, mode: 'general', target, progress: totals.purchases % target, credits: Math.floor(totals.purchases / target) * Number(config.reward_credits) };
  }
  const target = Math.max(1, Number(config.product_quantity));
  return {
    ...base, mode: 'product', target, total_product_units: totals.productUnits, progress: totals.productUnits % target,
    rewards: Math.floor(totals.productUnits / target) * Number(config.reward_quantity), product_name: totals.productName,
  };
}

export function emptyLoyaltyProgress(config: LoyaltySettings, productName = 'Produto'): LoyaltyProgress {
  return buildLoyaltyProgress(config, { purchases: 0, amountCents: 0, productUnits: 0, redeemed: 0, productName });
}

/** Progresso como ficaria depois desta compra. */
export function addLoyaltyPurchase(config: LoyaltySettings, current: LoyaltyProgress, purchase: LoyaltyPurchase): LoyaltyProgress {
  const units = purchase.items.filter((item) => item.product_id === config.product_id).reduce((sum, item) => sum + item.quantity, 0);
  return buildLoyaltyProgress(config, {
    purchases: current.total_purchases + 1,
    amountCents: current.total_cents + purchase.totalCents,
    productUnits: current.total_product_units + units,
    redeemed: current.redeemed,
    productName: current.product_name,
  });
}

/** Progresso como ficaria depois de um ajuste manual de crédito (positivo ou negativo), no modo por valor. */
export function withAdjustedAmount(current: LoyaltyProgress, deltaCents: number): LoyaltyProgress {
  const total = Math.max(0, current.total_cents + deltaCents);
  const rewards = Math.floor(total / current.target);
  return { ...current, total_cents: total, progress: total % current.target, rewards, available: Math.max(0, rewards - current.redeemed) };
}

/** Progresso de um cliente; quem ainda não comprou aparece zerado. Null = nada a mostrar. */
export function loyaltyProgressFor(config: LoyaltySettings | null, progress: LoyaltyProgressMap | null, employeeId: number, productName?: string): LoyaltyProgress | null {
  if (!config?.enabled || !progress) return null;
  return progress[employeeId] ?? emptyLoyaltyProgress(config, productName);
}
