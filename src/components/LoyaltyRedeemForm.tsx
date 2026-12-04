import { useState } from 'react';
import type { LoyaltyRedeemPayload } from '../api/client';
import type { Product } from '../types';
import { centsToInput, formatBRL, parseOptionalBRLToCents } from '../utils/format';
import { MAX_REDEEM_QUANTITY, splitRedemption } from '../utils/loyalty';

interface LoyaltyRedeemFormProps {
  products: Product[];
  defaultCoverCents: number | null;
  onSubmit: (payload: LoyaltyRedeemPayload) => Promise<void>;
  onDone: () => void;
}

const fieldClass = 'min-h-11 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-800';
const labelClass = 'block text-[11px] font-semibold text-emerald-950';
const stepClass = 'h-11 w-11 shrink-0 rounded-lg border border-emerald-700 bg-white text-base font-semibold text-emerald-700 disabled:opacity-40';

export function LoyaltyRedeemForm({ products, defaultCoverCents, onSubmit, onDone }: LoyaltyRedeemFormProps) {
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [cover, setCover] = useState(centsToInput(defaultCoverCents));
  const [payment, setPayment] = useState<'paid' | 'pending'>('paid');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const product = products.find((item) => item.id === Number(productId));
  const coverCents = parseOptionalBRLToCents(cover);
  const split = product ? splitRedemption(product.price_cents, quantity, coverCents) : null;

  const confirm = async () => {
    if (coverCents !== null && coverCents <= 0) { setError('Informe um valor de brinde maior que zero ou deixe em branco.'); return; }
    setSubmitting(true);
    setError('');
    try {
      await onSubmit(product
        ? { product_id: product.id, quantity, cover_cents: coverCents, ...(split && split.extra > 0 ? { payment_status: payment } : {}), note }
        : { product_id: null, note });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-2">
      <label htmlFor="loyalty-redeem-product" className={labelClass}>Produto entregue (opcional, ao escolher baixa o estoque)</label>
      <select id="loyalty-redeem-product" value={productId} onChange={(e) => setProductId(e.target.value)} className={fieldClass}>
        <option value="">Não informar produto</option>
        {products.map((item) => <option key={item.id} value={item.id}>{item.name} ({formatBRL(item.price_cents)})</option>)}
      </select>

      {product && split && (
        <>
          <span className={labelClass}>Quantidade</span>
          <div className="flex items-center gap-3">
            <button type="button" aria-label="Diminuir quantidade" disabled={quantity <= 1} onClick={() => setQuantity(quantity - 1)} className={stepClass}>−</button>
            <output aria-live="polite" className="min-w-8 text-center text-sm font-semibold text-slate-900">{quantity}</output>
            <button type="button" aria-label="Aumentar quantidade" disabled={quantity >= MAX_REDEEM_QUANTITY} onClick={() => setQuantity(quantity + 1)} className={stepClass}>+</button>
          </div>
          <label htmlFor="loyalty-redeem-cover" className={labelClass}>Brinde cobre até (R$, em branco cobre tudo)</label>
          <input id="loyalty-redeem-cover" inputMode="decimal" value={cover} onChange={(e) => setCover(e.target.value)} placeholder="Ex.: 7,00" className={fieldClass} />
          <p aria-live="polite" className="rounded-lg bg-white p-2 text-xs text-slate-800">
            Total {formatBRL(split.total)} · brinde {formatBRL(split.covered)} · <span className="font-semibold">cliente paga {formatBRL(split.extra)}</span>
          </p>
          {split.extra > 0 && (
            <fieldset className="flex gap-4 text-xs text-slate-800">
              <legend className={labelClass}>Diferença de {formatBRL(split.extra)}</legend>
              {([['paid', 'Pagou agora'], ['pending', 'Ficou devendo']] as const).map(([value, text]) => (
                <label key={value} className="flex min-h-11 items-center gap-1.5">
                  <input type="radio" name="loyalty-redeem-payment" checked={payment === value} onChange={() => setPayment(value)} />
                  {text}
                </label>
              ))}
            </fieldset>
          )}
        </>
      )}

      <label htmlFor="loyalty-redeem-note" className={labelClass}>Observação (opcional)</label>
      <input id="loyalty-redeem-note" maxLength={160} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: lanche entregue no balcão" className={fieldClass} />
      {error && <p role="alert" className="text-[11px] text-red-700">{error}</p>}
      <button type="button" onClick={confirm} disabled={submitting} className="min-h-11 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white disabled:opacity-50">
        {submitting ? 'Registrando…' : 'Confirmar entrega'}
      </button>
    </div>
  );
}
