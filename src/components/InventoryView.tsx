import { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Search, Trash2, X } from 'lucide-react';
import type { Product } from '../types';
import { api } from '../api/client';
import { CATEGORY_IMAGES, centsToInput, formatBRL, parseBRLToCents, parseOptionalBRLToCents } from '../utils/format';

interface InventoryViewProps {
  storeType?: 'complete' | 'lite';
  products: Product[];
  preselectedProductId?: number | null;
  onClearPreselected?: () => void;
  onDataChanged: () => Promise<void>;
}

/** Formulário em tela cheia no celular: o mesmo para cadastrar (product = null) e para editar. */
function ProductSheet({ product, onClose, onSaved }: { product: Product | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(product?.name ?? '');
  const [price, setPrice] = useState(product ? centsToInput(product.price_cents) : '');
  const [stock, setStock] = useState(product?.stock ?? 0);
  const [cost, setCost] = useState(centsToInput(product?.cost_cents));
  const [showCost, setShowCost] = useState(product?.cost_cents != null);
  const [fixPastSales, setFixPastSales] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const save = async (keepOpen: boolean) => {
    if (!name.trim()) { setError('Escreva o nome do produto.'); return; }
    if (!price.trim() || parseBRLToCents(price) <= 0) { setError('Escreva o preço de venda. Exemplo: 5,50'); return; }
    setSaving(true); setError('');
    try {
      const priceCents = parseBRLToCents(price), costCents = parseOptionalBRLToCents(cost);
      if (product) {
        await api.updateProduct(product.id, { name: name.trim(), description: product.description, category: product.category, image_url: product.image_url, price_cents: priceCents, cost_cents: costCents, apply_cost_to_past_sales: fixPastSales, min_stock: product.min_stock, available: 1 });
        if (stock !== product.stock) await api.adjustStock(product.id, { type: 'adjustment', new_stock: stock, reason: 'Quantidade corrigida pelo estoque' });
      } else {
        await api.createProduct({ name: name.trim(), description: '', category: 'Outros', image_url: CATEGORY_IMAGES.Outros, price_cents: priceCents, cost_cents: costCents, stock, min_stock: 0, available: 1 });
      }
      await onSaved();
      if (keepOpen) { setName(''); setPrice(''); setStock(0); setCost(''); }
      else onClose();
    } catch (err) { setError((err as Error).message || 'Não foi possível salvar. Tente de novo.'); }
    finally { setSaving(false); }
  };

  const remove = async () => {
    if (!product) return;
    setSaving(true); setError('');
    try { await api.deleteProduct(product.id); await onSaved(); onClose(); }
    catch (err) { setError((err as Error).message || 'Não foi possível excluir.'); setConfirmDelete(false); }
    finally { setSaving(false); }
  };

  const costAbovePrice = (parseOptionalBRLToCents(cost) ?? 0) > parseBRLToCents(price) && parseBRLToCents(price) > 0;
  const field = 'w-full min-h-12 rounded-xl border border-slate-300 bg-white px-4 text-base';
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 sm:items-center sm:p-4" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={product ? 'Editar produto' : 'Cadastrar produto'} onClick={(e) => e.stopPropagation()} className="flex max-h-[94dvh] w-full max-w-lg flex-col rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h3 className="text-lg font-semibold text-slate-900">{product ? 'Editar produto' : 'Cadastrar produto'}</h3>
          <button onClick={onClose} disabled={saving} aria-label="Fechar" className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-5 overflow-y-auto px-5 py-5">
          {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          <label className="block space-y-1.5 text-sm font-semibold text-slate-800">Nome do produto
            <input autoFocus={!product} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Trufa de chocolate" className={`${field} font-normal`} />
          </label>
          <label className="block space-y-1.5 text-sm font-semibold text-slate-800">Preço de venda (R$)
            <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0,00" className={`${field} font-mono font-normal`} />
          </label>
          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-slate-800">{product ? 'Quantos tem agora?' : 'Quantos você tem?'}</p>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => setStock((v) => Math.max(0, v - 1))} aria-label="Diminuir quantidade" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white"><Minus className="h-5 w-5" /></button>
              <input inputMode="numeric" aria-label="Quantidade" value={stock} onChange={(e) => setStock(Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, '')) || 0)))} className="h-12 min-w-0 flex-1 rounded-xl border border-slate-300 text-center font-mono text-xl font-semibold" />
              <button type="button" onClick={() => setStock((v) => v + 1)} aria-label="Aumentar quantidade" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white"><Plus className="h-5 w-5" /></button>
            </div>
          </div>
          {showCost ? (
            <div className="space-y-2">
              <label className="block space-y-1.5 text-sm font-semibold text-slate-800">Quanto você pagou em cada um (R$)
                <input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="Deixe em branco se não souber" className={`${field} font-mono font-normal`} />
                <span className="block text-xs font-normal text-slate-500">Valor de uma unidade só, não o total da compra. Serve para mostrar seu lucro.</span>
              </label>
              {costAbovePrice && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Esse custo é maior que o preço de venda. Confira se não é o total da compra.</p>}
              {product && (
                <label className="flex min-h-11 items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm text-slate-700">
                  <input type="checkbox" checked={fixPastSales} onChange={(e) => setFixPastSales(e.target.checked)} className="mt-0.5 h-4 w-4" />
                  <span>Corrigir também o lucro das vendas já feitas<span className="block text-xs text-slate-500">Use se o custo estava errado. Todas as vendas deste produto passam a usar o valor acima.</span></span>
                </label>
              )}
            </div>
          ) : (
            <button type="button" onClick={() => setShowCost(true)} className="min-h-11 text-sm font-semibold text-emerald-700">+ Informar quanto paguei (para ver o lucro)</button>
          )}
          {product && (confirmDelete ? (
            <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50 p-4">
              <p className="text-sm text-red-900">Tem certeza que quer apagar <strong>{product.name}</strong>? Isso não pode ser desfeito. Produtos que já foram vendidos não podem ser apagados.</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setConfirmDelete(false)} disabled={saving} className="min-h-12 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700">Não, voltar</button>
                <button type="button" onClick={remove} disabled={saving} className="min-h-12 rounded-xl bg-red-600 text-sm font-semibold text-white disabled:opacity-50">Sim, apagar</button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-red-700"><Trash2 className="h-4 w-4" />Apagar este produto</button>
          ))}
        </div>
        <div className="space-y-2 border-t border-slate-200 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
          <button onClick={() => void save(false)} disabled={saving} className="min-h-12 w-full rounded-xl bg-emerald-700 text-base font-semibold text-white disabled:opacity-50">{saving ? 'Salvando…' : product ? 'Salvar alterações' : 'Salvar produto'}</button>
          {!product && <button onClick={() => void save(true)} disabled={saving} className="min-h-12 w-full rounded-xl border border-emerald-700 text-sm font-semibold text-emerald-800 disabled:opacity-50">Salvar e cadastrar outro</button>}
        </div>
      </div>
    </div>
  );
}

export function InventoryView({ products, preselectedProductId, onClearPreselected, onDataChanged }: InventoryViewProps) {
  const [search, setSearch] = useState('');
  const [sheet, setSheet] = useState<{ product: Product | null } | null>(null);

  useEffect(() => {
    if (!preselectedProductId) return;
    const found = products.find((p) => p.id === preselectedProductId);
    if (found) setSheet({ product: found });
    onClearPreselected?.();
  }, [preselectedProductId, products, onClearPreselected]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => !q || p.name.toLowerCase().includes(q));
  }, [products, search]);
  const outOfStock = products.filter((p) => p.stock === 0).length;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Meus produtos</h2>
          <p className="text-sm text-slate-500">{products.length === 0 ? 'Nenhum produto ainda.' : `${products.length} ${products.length === 1 ? 'produto' : 'produtos'}${outOfStock ? ` · ${outOfStock} sem estoque` : ''}`}</p>
        </div>
        <button onClick={() => setSheet({ product: null })} className="min-h-12 shrink-0 rounded-xl bg-emerald-700 px-5 text-sm font-semibold text-white">Cadastrar produto</button>
      </header>

      {products.length > 5 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar produto pelo nome" aria-label="Buscar produto" className="min-h-12 w-full rounded-xl border border-slate-300 bg-white pl-11 pr-4 text-base" />
        </div>
      )}

      {products.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="text-base font-semibold text-slate-800">Cadastre seu primeiro produto</p>
          <p className="mt-1 text-sm text-slate-500">Você só precisa do nome, do preço e de quantos tem.</p>
        </div>
      ) : visible.length === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-center text-sm text-slate-500">Nenhum produto com esse nome.</p>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {visible.map((product) => (
            <li key={product.id}>
              <button onClick={() => setSheet({ product })} aria-label={`Editar ${product.name}`} className="flex min-h-[72px] w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50">
                <span className="min-w-0">
                  <span className="block truncate text-base font-semibold text-slate-900">{product.name}</span>
                  <span className={`block text-sm ${product.stock === 0 ? 'font-semibold text-red-600' : 'text-slate-500'}`}>{product.stock === 0 ? 'Acabou' : `Tem ${product.stock}`}</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-mono text-base font-semibold tabular-nums text-slate-900">{formatBRL(product.price_cents)}</span>
                  <span className="block text-xs font-semibold text-emerald-700">Editar</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {sheet && <ProductSheet key={sheet.product?.id ?? 'novo'} product={sheet.product} onClose={() => setSheet(null)} onSaved={onDataChanged} />}
    </div>
  );
}
