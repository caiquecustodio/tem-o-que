import { useMemo, useState } from 'react';
import { ChevronDown, Search, UserPlus } from 'lucide-react';
import type { Employee, LoyaltyProgress, LoyaltySettings, Product, StoreSettings } from '../types';
import { api } from '../api/client';
import { loyaltyProgressFor, type LoyaltyProgressMap } from '../utils/loyalty';
import { LoyaltyCardPanel } from './LoyaltyCardPanel';
import { LoyaltyIndicator } from './LoyaltyIndicator';

interface LiteCustomersViewProps {
  customers: Employee[];
  products: Product[];
  settings: StoreSettings;
  loyaltySettings: LoyaltySettings | null;
  loyaltyProgress: LoyaltyProgressMap | null;
  onDataChanged: () => Promise<unknown>;
}

export function LiteCustomersView({ customers, products, settings, loyaltySettings, loyaltyProgress, onDataChanged }: LiteCustomersViewProps) {
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const filtered = useMemo(() => customers.filter((c) => c.active && c.name.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name)), [customers, query]);
  const productName = products.find((product) => product.id === loyaltySettings?.product_id)?.name;

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError('');
    try {
      await api.createCustomer(name.trim());
      setName('');
      await onDataChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const adjust = async (customerId: number, payload: { amount_cents: number; note: string }) => {
    await api.adjustLoyaltyCredit(customerId, payload);
    await onDataChanged();
  };

  const redeem = async (customerId: number, payload: { product_id?: number | null; note: string }) => {
    await api.redeemLoyaltyReward(customerId, payload);
    await onDataChanged();
  };

  return (
    <section className="mx-auto max-w-3xl space-y-4">
      <header>
        <h2 className="text-lg font-semibold">Clientes</h2>
        <p className="text-sm text-slate-500">{loyaltySettings?.enabled ? 'Toque no cliente para ver o cartão fidelidade.' : 'Cadastro simples pelo nome.'}</p>
      </header>
      <form onSubmit={add} className="flex gap-2 rounded-2xl border border-slate-200 bg-white p-3">
        <input maxLength={120} required value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome do cliente" aria-label="Nome do cliente" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm" />
        <button disabled={saving} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50"><UserPlus className="h-4 w-4" />Adicionar</button>
      </form>
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <label className="flex items-center gap-2 border-b border-slate-100 p-3">
          <Search className="h-4 w-4 text-slate-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar cliente" className="w-full text-sm outline-none" />
        </label>
        <div className="divide-y divide-slate-100">
          {filtered.map((customer) => {
            const card: LoyaltyProgress | null = loyaltyProgressFor(loyaltySettings, loyaltyProgress, customer.id, productName);
            if (!card || !loyaltySettings) return <p key={customer.id} className="px-4 py-3 text-sm font-medium">{customer.name}</p>;
            const open = openId === customer.id;
            return (
              <div key={customer.id}>
                <button type="button" aria-expanded={open} onClick={() => setOpenId(open ? null : customer.id)} className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
                  <span className="min-w-0 flex-1 space-y-1.5">
                    <span className="block truncate text-sm font-medium">{customer.name}</span>
                    <LoyaltyIndicator progress={card} compact />
                  </span>
                  <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-slate-400 ${open ? 'rotate-180' : ''}`} />
                </button>
                {open && (
                  <LoyaltyCardPanel
                    config={loyaltySettings}
                    progress={card}
                    customerName={customer.name}
                    storeName={settings.store_name}
                    logoDataUrl={settings.logo_data_url}
                    pixKey={settings.pix_key}
                    pixKeyType={settings.pix_key_type}
                    products={products}
                    onAdjust={(payload) => adjust(customer.id, payload)}
                    onRedeem={(payload) => redeem(customer.id, payload)}
                  />
                )}
              </div>
            );
          })}
          {filtered.length === 0 && <p className="p-6 text-center text-sm text-slate-500">Nenhum cliente encontrado.</p>}
        </div>
      </div>
    </section>
  );
}
