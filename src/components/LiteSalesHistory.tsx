import { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Search, X } from 'lucide-react';
import type { Employee, Product, Sale } from '../types';
import { api } from '../api/client';
import { centsToInput, formatBRL, parseBRLToCents } from '../utils/format';

type Filter = 'all' | 'paid' | 'pending';

const timeFormat = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

function dayTitle(iso: string) {
  const date = new Date(iso), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Hoje';
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return 'Ontem';
  return date.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}

const itemsSummary = (sale: Sale) => sale.items.map((item) => `${item.quantity} ${item.product_name}`).join(', ');

interface DraftItem { product_id: number; name: string; quantity: number; price: string }

function EditSaleSheet({ sale, products, employees, onClose, onSaved }: { sale: Sale; products: Product[]; employees: Employee[]; onClose: () => void; onSaved: () => void }) {
  const [items, setItems] = useState<DraftItem[]>(() => sale.items.map((it) => ({ product_id: it.product_id, name: it.product_name, quantity: it.quantity, price: centsToInput(it.unit_price_cents) })));
  const [employeeId, setEmployeeId] = useState(sale.employee_id);
  const [paid, setPaid] = useState(sale.payment_status !== 'pending');
  const [adding, setAdding] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const total = items.reduce((sum, it) => sum + parseBRLToCents(it.price) * it.quantity, 0);
  const originalQty = (productId: number) => sale.items.find((it) => it.product_id === productId)?.quantity ?? 0;
  const maxQty = (productId: number) => (products.find((p) => p.id === productId)?.stock ?? 0) + originalQty(productId);
  const customers = employees.filter((e) => e.active === 1 || e.id === sale.employee_id);
  const addable = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products.filter((p) => p.available && (!q || p.name.toLowerCase().includes(q)));
  }, [products, productSearch]);

  const change = (index: number, patch: Partial<DraftItem>) => setItems((list) => list.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  const step = (index: number, delta: number) => {
    const it = items[index]!, next = it.quantity + delta;
    if (next < 1) return;
    if (next > maxQty(it.product_id)) { setError(`Só tem ${maxQty(it.product_id)} de ${it.name} no estoque.`); return; }
    setError(''); change(index, { quantity: next });
  };
  const addProduct = (product: Product) => {
    setError('');
    const index = items.findIndex((it) => it.product_id === product.id);
    if (index >= 0) step(index, 1);
    else if (product.stock < 1) setError(`${product.name} está sem estoque.`);
    else setItems((list) => [...list, { product_id: product.id, name: product.name, quantity: 1, price: centsToInput(product.price_cents) }]);
    setAdding(false); setProductSearch('');
  };

  const save = async () => {
    if (!items.length) { setError('A venda precisa ter pelo menos um produto. Para apagar a venda inteira, use "Cancelar esta venda".'); return; }
    setSaving(true); setError('');
    try {
      await api.editSale(sale.id, { employee_id: employeeId, payment_status: paid ? 'paid' : 'pending', items: items.map((it) => ({ product_id: it.product_id, quantity: it.quantity, unit_price_cents: parseBRLToCents(it.price) })) });
      onSaved();
    } catch (err) { setError((err as Error).message || 'Não foi possível salvar. Confira a internet e tente de novo.'); setSaving(false); }
  };
  const cancelSale = async () => {
    setSaving(true); setError('');
    try { await api.cancelSale(sale.id, 'Cancelada pelo histórico de vendas'); onSaved(); }
    catch (err) { setError((err as Error).message || 'Não foi possível cancelar.'); setSaving(false); setConfirmCancel(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 sm:items-center sm:p-4" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Editar venda" onClick={(e) => e.stopPropagation()} className="flex max-h-[94dvh] w-full max-w-lg flex-col rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">Editar venda</h3>
            <p className="text-xs text-slate-500">{dayTitle(sale.created_at)}, {timeFormat.format(new Date(sale.created_at))}</p>
          </div>
          <button onClick={onClose} disabled={saving} aria-label="Fechar" className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>

        <div className="space-y-5 overflow-y-auto px-5 py-5">
          {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}

          <label className="block space-y-1.5 text-sm font-semibold text-slate-800">Cliente
            <select value={employeeId} onChange={(e) => setEmployeeId(Number(e.target.value))} className="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base font-normal">
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>

          <div className="space-y-3">
            <p className="text-sm font-semibold text-slate-800">O que foi vendido</p>
            {items.map((it, index) => (
              <div key={it.product_id} className="space-y-3 rounded-2xl border border-slate-200 p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-base font-semibold text-slate-900">{it.name}</p>
                  <button onClick={() => { setError(''); setItems((list) => list.filter((_, i) => i !== index)); }} className="min-h-10 shrink-0 px-2 text-sm font-semibold text-red-700">Tirar</button>
                </div>
                <div className="flex items-end gap-3">
                  <div className="space-y-1">
                    <p className="text-xs text-slate-500">Quantidade</p>
                    <div className="flex items-center gap-2">
                      <button onClick={() => step(index, -1)} disabled={it.quantity <= 1} aria-label={`Diminuir ${it.name}`} className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 disabled:opacity-40"><Minus className="h-4 w-4" /></button>
                      <span className="w-8 text-center font-mono text-lg font-semibold">{it.quantity}</span>
                      <button onClick={() => step(index, 1)} aria-label={`Aumentar ${it.name}`} className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300"><Plus className="h-4 w-4" /></button>
                    </div>
                  </div>
                  <label className="min-w-0 flex-1 space-y-1">
                    <span className="text-xs text-slate-500">Preço de cada (R$)</span>
                    <input inputMode="decimal" value={it.price} onChange={(e) => change(index, { price: e.target.value })} className="min-h-11 w-full rounded-xl border border-slate-300 px-3 font-mono text-base" />
                  </label>
                </div>
                <p className="text-right text-sm text-slate-600">Subtotal: <strong className="font-mono">{formatBRL(parseBRLToCents(it.price) * it.quantity)}</strong></p>
              </div>
            ))}
            {adding ? (
              <div className="space-y-2 rounded-2xl border border-slate-200 p-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input autoFocus value={productSearch} onChange={(e) => setProductSearch(e.target.value)} placeholder="Buscar produto" aria-label="Buscar produto para adicionar" className="min-h-11 w-full rounded-xl border border-slate-300 pl-9 pr-3 text-base" />
                </div>
                <ul className="max-h-52 divide-y divide-slate-100 overflow-y-auto">
                  {addable.length === 0 && <li className="p-3 text-sm text-slate-500">Nenhum produto encontrado.</li>}
                  {addable.map((p) => (
                    <li key={p.id}><button onClick={() => addProduct(p)} className="flex min-h-12 w-full items-center justify-between gap-2 px-2 text-left"><span className="truncate text-sm font-medium">{p.name}</span><span className="shrink-0 font-mono text-sm text-slate-600">{formatBRL(p.price_cents)}</span></button></li>
                  ))}
                </ul>
                <button onClick={() => { setAdding(false); setProductSearch(''); }} className="min-h-10 text-sm font-semibold text-slate-600">Fechar lista</button>
              </div>
            ) : (
              <button onClick={() => setAdding(true)} className="min-h-12 w-full rounded-xl border border-dashed border-emerald-700 text-sm font-semibold text-emerald-800">+ Colocar mais um produto</button>
            )}
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-slate-800">Pagamento</legend>
            <div className="grid grid-cols-2 gap-2">
              {([{ value: true, label: 'Pagou' }, { value: false, label: 'Não pagou' }] as const).map((option) => (
                <button type="button" key={option.label} onClick={() => setPaid(option.value)} aria-pressed={paid === option.value} className={`min-h-12 rounded-xl border text-base font-semibold ${paid === option.value ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-slate-300 text-slate-600'}`}>{option.label}</button>
              ))}
            </div>
          </fieldset>

          {confirmCancel ? (
            <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50 p-4">
              <p className="text-sm text-red-900">Cancelar esta venda de <strong>{formatBRL(sale.total_cents)}</strong>? Os produtos voltam para o estoque e o valor sai das suas vendas.</p>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setConfirmCancel(false)} disabled={saving} className="min-h-12 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700">Não, voltar</button>
                <button onClick={cancelSale} disabled={saving} className="min-h-12 rounded-xl bg-red-600 text-sm font-semibold text-white disabled:opacity-50">Sim, cancelar</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirmCancel(true)} className="min-h-11 text-sm font-semibold text-red-700">Cancelar esta venda</button>
          )}
        </div>

        <div className="space-y-3 border-t border-slate-200 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
          <div className="flex items-baseline justify-between"><span className="text-sm font-medium text-slate-600">Novo total</span><span className="font-mono text-2xl font-bold tabular-nums text-slate-900">{formatBRL(total)}</span></div>
          <button onClick={() => void save()} disabled={saving} className="min-h-12 w-full rounded-xl bg-emerald-700 text-base font-semibold text-white disabled:opacity-50">{saving ? 'Salvando…' : 'Salvar alterações'}</button>
        </div>
      </div>
    </div>
  );
}

/** Lista de vendas por dia, em palavras simples. Tocar numa venda abre a edição item por item. */
export function LiteSalesHistory({ sales, products, employees, onChanged }: { sales: Sale[]; products: Product[]; employees: Employee[]; onChanged: () => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Sale | null>(null);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => {
      if (filter === 'paid' && !(s.status === 'active' && s.payment_status !== 'pending')) return false;
      if (filter === 'pending' && !(s.status === 'active' && s.payment_status === 'pending')) return false;
      return !q || s.employee_name.toLowerCase().includes(q) || s.items.some((it) => it.product_name.toLowerCase().includes(q));
    });
  }, [sales, filter, search]);

  const days = useMemo(() => {
    const groups: Array<{ key: string; title: string; total: number; sales: Sale[] }> = [];
    for (const sale of visible) {
      const key = dayKey(sale.created_at);
      let group = groups.find((g) => g.key === key);
      if (!group) { group = { key, title: dayTitle(sale.created_at), total: 0, sales: [] }; groups.push(group); }
      group.sales.push(sale);
      if (sale.status === 'active') group.total += sale.total_cents;
    }
    return groups;
  }, [visible]);

  const filters: Array<{ id: Filter; label: string }> = [{ id: 'all', label: 'Todas' }, { id: 'paid', label: 'Pagas' }, { id: 'pending', label: 'Devendo' }];
  return (
    <section className="space-y-4" aria-label="Lista de vendas">
      <div>
        <h3 className="text-base font-semibold text-slate-900">Cada venda</h3>
        <p className="text-sm text-slate-500">Toque em uma venda para mudar produto, quantidade ou preço.</p>
      </div>
      <div className="flex gap-2" role="group" aria-label="Filtrar vendas">
        {filters.map((f) => <button key={f.id} onClick={() => setFilter(f.id)} aria-pressed={filter === f.id} className={`min-h-11 flex-1 rounded-xl border text-sm font-semibold ${filter === f.id ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-slate-300 bg-white text-slate-600'}`}>{f.label}</button>)}
      </div>
      {sales.length > 6 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar pelo nome do cliente ou produto" aria-label="Buscar venda" className="min-h-12 w-full rounded-xl border border-slate-300 bg-white pl-11 pr-4 text-base" />
        </div>
      )}
      {days.length === 0 && <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">{sales.length === 0 ? 'Nenhuma venda neste mês ainda.' : 'Nenhuma venda encontrada com esse filtro.'}</p>}
      {days.map((day) => (
        <div key={day.key} className="space-y-2">
          <div className="flex items-baseline justify-between px-1">
            <h4 className="text-sm font-semibold capitalize text-slate-700">{day.title}</h4>
            <span className="text-sm text-slate-500">Vendeu <strong className="font-mono text-slate-800">{formatBRL(day.total)}</strong></span>
          </div>
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {day.sales.map((sale) => {
              const cancelled = sale.status !== 'active', pending = sale.payment_status === 'pending';
              const body = (
                <>
                  <span className="min-w-0">
                    <span className="block truncate text-base font-semibold text-slate-900">{sale.employee_name}</span>
                    <span className="block truncate text-sm text-slate-500">{itemsSummary(sale)}</span>
                    <span className="block text-xs text-slate-400">{timeFormat.format(new Date(sale.created_at))}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={`block font-mono text-base font-semibold tabular-nums ${cancelled ? 'text-slate-400 line-through' : 'text-slate-900'}`}>{formatBRL(sale.total_cents)}</span>
                    <span className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${cancelled ? 'bg-slate-100 text-slate-500' : pending ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>{sale.status === 'cancelled' ? 'Cancelada' : sale.status === 'corrected' ? 'Corrigida' : pending ? 'Devendo' : 'Pago'}</span>
                  </span>
                </>
              );
              return (
                <li key={sale.id}>
                  {cancelled || sale.id <= 0
                    ? <div className="flex min-h-[76px] items-center justify-between gap-3 px-4 py-3 opacity-80">{body}</div>
                    : <button onClick={() => setEditing(sale)} aria-label={`Editar venda de ${sale.employee_name}`} className="flex min-h-[76px] w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50">{body}</button>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {editing && <EditSaleSheet key={editing.id} sale={editing} products={products} employees={employees} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged(); }} />}
    </section>
  );
}
