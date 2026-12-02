import { useState, type FormEvent } from 'react';
import type { LoyaltyProgress } from '../types';
import { formatBRL } from '../utils/format';
import { withAdjustedAmount } from '../utils/loyalty';

export interface LoyaltyAdjustPayload {
  amount_cents: number;
  note: string;
}

interface LoyaltyCreditFormProps {
  progress: LoyaltyProgress;
  onSubmit: (payload: LoyaltyAdjustPayload) => Promise<void>;
  onDone: () => void;
}

/** "45", "45,50" ou "1.045,50" em centavos; null se não for um valor válido. */
function parseCents(text: string): number | null {
  const clean = text.trim().replace(/^R\$\s*/i, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return cents > 0 ? cents : null;
}

export function LoyaltyCreditForm({ progress, onSubmit, onDone }: LoyaltyCreditFormProps) {
  const [direction, setDirection] = useState<1 | -1>(1);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const cents = parseCents(value);
  const tooMuch = direction === -1 && cents !== null && cents > progress.total_cents;
  const preview = cents !== null && !tooMuch ? withAdjustedAmount(progress, direction * cents) : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (cents === null) return setError('Informe um valor, por exemplo 45,00.');
    if (tooMuch) return setError(`Dá para retirar no máximo ${formatBRL(progress.total_cents)}.`);
    setSubmitting(true);
    setError('');
    try {
      await onSubmit({ amount_cents: direction * cents, note });
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      <div role="group" aria-label="Tipo de ajuste" className="grid grid-cols-2 gap-2">
        {([[1, 'Adicionar crédito'], [-1, 'Retirar crédito']] as const).map(([option, label]) => (
          <button key={option} type="button" aria-pressed={direction === option} onClick={() => { setDirection(option); setError(''); }}
            className={`min-h-11 rounded-lg border px-2 text-xs font-semibold ${direction === option ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-200 bg-white text-slate-700'}`}>
            {label}
          </button>
        ))}
      </div>
      <label className="block text-[11px] font-semibold text-emerald-950">
        Valor (R$)
        <input inputMode="decimal" autoFocus value={value} onChange={(e) => { setValue(e.target.value); setError(''); }} placeholder="Ex.: 45,00"
          className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-800" />
      </label>
      <label className="block text-[11px] font-semibold text-emerald-950">
        Observação (opcional)
        <input maxLength={160} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: saldo do cartão de papel"
          className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-normal text-slate-800" />
      </label>
      {preview && (
        <p aria-live="polite" className="text-[11px] text-emerald-950">
          O cartão ficará em <strong>{formatBRL(preview.progress)} de {formatBRL(preview.target)}</strong>
          {preview.available > 0 && <>, com <strong>{preview.available} para entregar</strong></>}.
        </p>
      )}
      {error && <p role="alert" className="text-[11px] text-red-700">{error}</p>}
      <button type="submit" disabled={submitting} className="min-h-11 rounded-lg bg-emerald-700 px-4 text-xs font-semibold text-white disabled:opacity-50">
        {submitting ? 'Salvando…' : 'Salvar crédito'}
      </button>
    </form>
  );
}
