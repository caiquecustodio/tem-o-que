import { Gift } from 'lucide-react';
import type { LoyaltyProgress } from '../types';
import { formatBRL } from '../utils/format';

interface LoyaltyIndicatorProps {
  progress: LoyaltyProgress;
  /** Como ficaria com o carrinho atual. */
  projected?: LoyaltyProgress | null;
  compact?: boolean;
}

function amount(progress: LoyaltyProgress, value: number) {
  return progress.mode === 'value' ? formatBRL(value) : String(value);
}

function unit(progress: LoyaltyProgress) {
  return progress.mode === 'general' ? ' compras' : progress.mode === 'product' ? ` ${progress.product_name}` : '';
}

function summary(progress: LoyaltyProgress) {
  return `${amount(progress, progress.progress)} de ${amount(progress, progress.target)}${unit(progress)}`;
}

/** Texto do que a venda atual conquista, ou null se ela não fecha o cartão. */
function earnedByCart(current: LoyaltyProgress, next: LoyaltyProgress) {
  if (next.mode === 'general') return next.credits > current.credits ? `${next.credits - current.credits} crédito(s)` : null;
  const gained = next.rewards - current.rewards;
  if (gained <= 0) return null;
  if (next.mode === 'product') return `${gained} unidade(s)`;
  return gained === 1 ? next.reward_label : `${gained}× ${next.reward_label}`;
}

export function LoyaltyIndicator({ progress, projected, compact = false }: LoyaltyIndicatorProps) {
  const earned = projected ? earnedByCart(progress, projected) : null;
  const percent = (value: number) => Math.min(100, (value / progress.target) * 100);
  const current = percent(progress.progress);
  const preview = projected ? (earned ? 100 : percent(projected.progress)) : 0;
  const missing = amount(progress, progress.target - progress.progress);
  const pending = progress.available > 0 ? `${progress.available} para entregar` : null;

  return (
    <div className={compact ? 'space-y-1' : 'space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3'}>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700">
          <Gift aria-hidden="true" className="h-3 w-3 shrink-0 text-amber-700" />
          <span className="font-mono tabular-nums">{summary(progress)}</span>
        </span>
        {pending && <span className="rounded-full bg-amber-700 px-2 py-0.5 text-[10px] font-semibold text-white">{pending}</span>}
      </div>
      <div role="progressbar" aria-label="Progresso do cartão fidelidade" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(current)} aria-valuetext={summary(progress)} className="relative h-1.5 overflow-hidden rounded-full bg-slate-200">
        {projected && <span className="absolute inset-y-0 left-0 bg-amber-300 transition-[width] motion-reduce:transition-none" style={{ width: `${preview}%` }} />}
        <span className="absolute inset-y-0 left-0 bg-amber-600" style={{ width: `${current}%` }} />
      </div>
      {!compact && (
        <p aria-live="polite" className={`text-[11px] ${earned ? 'font-semibold text-amber-900' : 'text-slate-600'}`}>
          {earned ? `Esta venda completa o cartão: ganha ${earned}!`
            : projected ? `Com esta venda: ${summary(projected)}`
              : `Falta ${missing}${unit(progress)} para completar`}
        </p>
      )}
    </div>
  );
}
