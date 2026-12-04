/**
 * Regra única do progresso de fidelidade (por valor gasto), usada pelo Worker (dados do servidor)
 * e pelo app (vendas na fila e prévia do carrinho). Sem dependências de navegador.
 */
import type { LoyaltyProgress, LoyaltySettings } from '../types';

export type LoyaltyProgressMap = Record<number, LoyaltyProgress>;

export function buildLoyaltyProgress(config: LoyaltySettings, amountCents: number, redeemed: number): LoyaltyProgress {
  const target = Math.max(1, Number(config.threshold_cents ?? 7000));
  const total = Math.max(0, amountCents);
  const rewards = Math.floor(total / target);
  return {
    target, rewards, redeemed, total_cents: total, progress: total % target,
    available: Math.max(0, rewards - redeemed), reward_label: String(config.reward_label ?? '1 lanche'),
  };
}

export const MAX_REDEEM_QUANTITY = 99;

/** Divide o valor do que foi entregue entre o brinde e o que o cliente paga. `coverCents` null = brinde cobre tudo. */
export function splitRedemption(unitPriceCents: number, quantity: number, coverCents: number | null) {
  const total = unitPriceCents * quantity;
  const covered = coverCents === null ? total : Math.min(total, Math.max(0, coverCents));
  return { total, covered, extra: total - covered };
}

/** Progresso depois de somar (compra) ou retirar (ajuste negativo) um valor. */
export function addLoyaltyAmount(current: LoyaltyProgress, deltaCents: number): LoyaltyProgress {
  const total = Math.max(0, current.total_cents + deltaCents);
  const rewards = Math.floor(total / current.target);
  return { ...current, total_cents: total, progress: total % current.target, rewards, available: Math.max(0, rewards - current.redeemed) };
}

/** Progresso de um cliente; quem ainda não comprou aparece zerado. Null = nada a mostrar. */
export function loyaltyProgressFor(config: LoyaltySettings | null, progress: LoyaltyProgressMap | null, employeeId: number): LoyaltyProgress | null {
  if (!config?.enabled || !progress) return null;
  return progress[employeeId] ?? buildLoyaltyProgress(config, 0, 0);
}
