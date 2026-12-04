import { useEffect, useState } from 'react';
import { Download, Gift, LoaderCircle } from 'lucide-react';
import type { LoyaltyProgress, LoyaltySettings, PixKeyType, Product } from '../types';
import type { LoyaltyRedeemPayload } from '../api/client';
import { defaultRewardCoverCents, generateLoyaltyCardImage } from '../utils/loyaltyCardImage';
import { LoyaltyRedeemForm } from './LoyaltyRedeemForm';
import { LoyaltyCreditForm, type LoyaltyAdjustPayload } from './LoyaltyCreditForm';

interface LoyaltyCardPanelProps {
  config: LoyaltySettings;
  progress: LoyaltyProgress;
  customerName: string;
  storeName: string;
  logoDataUrl?: string;
  pixKey?: string;
  pixKeyType?: PixKeyType;
  products?: Product[];
  onAdjust?: (payload: LoyaltyAdjustPayload) => Promise<void>;
  onRedeem?: (payload: LoyaltyRedeemPayload) => Promise<void>;
}

export function LoyaltyCardPanel({ config, progress, customerName, storeName, logoDataUrl, pixKey, pixKeyType, products = [], onAdjust, onRedeem }: LoyaltyCardPanelProps) {
  const [image, setImage] = useState('');
  const [showRedeem, setShowRedeem] = useState(false);
  const [showCredit, setShowCredit] = useState(false);
  // Trocar de cliente fecha o formulário para o crédito não ir para a pessoa errada.
  useEffect(() => { setShowCredit(false); setShowRedeem(false); }, [customerName]);

  useEffect(() => {
    let current = true;
    generateLoyaltyCardImage({ config, progress, customerName, storeName, logoDataUrl, pixKey, pixKeyType })
      .then((url) => { if (current) setImage(url); })
      .catch(() => { if (current) setImage(''); });
    return () => { current = false; };
  }, [config, progress, customerName, storeName, logoDataUrl, pixKey, pixKeyType]);

  const download = () => {
    if (!image) return;
    const link = document.createElement('a');
    link.href = image;
    link.download = `cartao-fidelidade-${customerName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'cliente'}.png`;
    link.click();
  };

  return (
    <section className="border-b border-slate-200 p-4 sm:p-6 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Gift className="h-4 w-4 text-emerald-700" />
          <h3 className="text-sm font-semibold text-slate-900">Cartão fidelidade</h3>
        </div>
        <button type="button" onClick={download} disabled={!image} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
          {image ? <Download className="h-3.5 w-3.5" /> : <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          Baixar imagem
        </button>
      </div>
      {image ? <img src={image} alt={`Cartão fidelidade de ${customerName}`} className="h-auto max-h-[75vh] w-auto max-w-full rounded-2xl shadow-sm sm:max-w-2xl" /> : <div className="h-36 max-w-2xl animate-pulse rounded-2xl bg-slate-100" />}

      {onAdjust && (
        <div className="max-w-2xl space-y-2">
          <button type="button" aria-expanded={showCredit} onClick={() => setShowCredit((open) => !open)} className="min-h-11 rounded-lg border border-emerald-700 px-3 text-xs font-semibold text-emerald-700">
            {showCredit ? 'Cancelar' : 'Editar crédito'}
          </button>
          {showCredit && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-3">
              <LoyaltyCreditForm key={customerName} progress={progress} onSubmit={onAdjust} onDone={() => setShowCredit(false)} />
            </div>
          )}
        </div>
      )}

      {onRedeem && (
        <div className="max-w-2xl rounded-xl border border-emerald-100 bg-emerald-50/60 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-emerald-950">
              <span className="font-semibold">{progress.available}</span> {progress.available === 1 ? 'recompensa disponível' : 'recompensas disponíveis'} para entrega
            </p>
            <button
              type="button"
              onClick={() => setShowRedeem((open) => !open)}
              disabled={progress.available <= 0}
              className="min-h-9 rounded-lg border border-emerald-700 px-3 text-xs font-semibold text-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {showRedeem ? 'Cancelar' : 'Registrar entrega'}
            </button>
          </div>
          {showRedeem && (
            <LoyaltyRedeemForm key={customerName} products={products} defaultCoverCents={defaultRewardCoverCents()} onSubmit={onRedeem} onDone={() => setShowRedeem(false)} />
          )}
        </div>
      )}
    </section>
  );
}
