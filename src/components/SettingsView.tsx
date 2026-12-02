import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { AlertCircle, CheckCircle2, Gift, ImagePlus, KeyRound, QrCode, RotateCcw, Save, Store, Trash2 } from 'lucide-react';
import type { LoyaltyProgress, LoyaltySettings, PixKeyType, Product, StoreSettings } from '../types';
import { api } from '../api/client';
import { buildBillingMessage, buildPixPayload, DEFAULT_BILLING_TEMPLATE, normalizePixKey } from '../utils/pix';
import {
  buildSectionPayload,
  buildSettingsPayload,
  hasUnsavedLoyaltyChanges,
  hasUnsavedSectionChanges,
  mergeSectionFromSaved,
  settingsToFormValues,
  type SettingsFormValues,
  type SettingsSectionId,
} from '../utils/settings';
import { generatePixBillingCardImage } from '../utils/pixCardImage';
import { generateLoyaltyCardImage } from '../utils/loyaltyCardImage';
import { centsToInput, parseBRLToCents } from '../utils/format';

interface SettingsViewProps {
  settings: StoreSettings | null;
  loyaltySettings: LoyaltySettings | null;
  products: Product[];
  onSettingsUpdated: (updated: StoreSettings) => void;
  onLoyaltySettingsUpdated: (updated: LoyaltySettings) => void;
}

const DEFAULT_LOYALTY: LoyaltySettings = {
  id: 1, enabled: 0, mode: 'product', card_title: 'Cartão fidelidade',
  card_message: 'Junte pontos e ganhe recompensas!', card_color: '#047857',
  product_id: null, product_quantity: 5, reward_quantity: 1,
  purchase_threshold: 5, reward_credits: 5, threshold_cents: 7000, reward_label: '1 lanche', starts_at: null, updated_at: '',
};

const KEY_TYPE_OPTIONS: Array<{ value: PixKeyType; label: string; hint: string }> = [
  { value: 'auto', label: 'Detectar automaticamente', hint: 'CPF, CNPJ, E-mail, Telefone ou Chave Aleatória' },
  { value: 'telefone', label: 'Telefone / WhatsApp', hint: 'Ex.: (11) 99999-0000' },
  { value: 'cpf_cnpj', label: 'CPF ou CNPJ', hint: 'Ex.: 123.456.789-00' },
  { value: 'email', label: 'E-mail', hint: 'Ex.: financeiro@loja.com.br' },
  { value: 'aleatoria', label: 'Chave aleatória (EVP)', hint: 'Ex.: 123e4567-e89b-12d3-a456-426614174000' },
];

/** Abas que gravam algo: cada uma tem o próprio botão de salvar, sempre no mesmo lugar. */
type SaveTabId = SettingsSectionId | 'loyalty';
type SettingsTabId = SaveTabId | 'security';

const TABS: ReadonlyArray<{ id: SettingsTabId; label: string; compactLabel: string; icon: LucideIcon }> = [
  { id: 'store', label: 'Loja e aparência', compactLabel: 'Loja', icon: Store },
  { id: 'pix', label: 'Pix', compactLabel: 'Pix', icon: QrCode },
  { id: 'loyalty', label: 'Fidelidade', compactLabel: 'Fidelidade', icon: Gift },
  { id: 'billing', label: 'Cobrança', compactLabel: 'Cobrança', icon: CheckCircle2 },
  { id: 'security', label: 'Segurança', compactLabel: 'Senha', icon: KeyRound },
];

const SAVE_COPY: Record<SaveTabId, { label: string; savingLabel: string; hint: string; success: string }> = {
  store: {
    label: 'Salvar loja e aparência',
    savingLabel: 'Salvando loja…',
    hint: 'Grava só o nome, a logo e as cores desta aba.',
    success: 'Loja e aparência salvas.',
  },
  pix: {
    label: 'Salvar configurações Pix',
    savingLabel: 'Salvando Pix…',
    hint: 'Grava só a chave, o WhatsApp, o recebedor e a cidade desta aba.',
    success: 'Dados do Pix salvos. A página de pedidos já usa a nova chave.',
  },
  billing: {
    label: 'Salvar mensagem de cobrança',
    savingLabel: 'Salvando mensagem…',
    hint: 'Grava só a mensagem padrão desta aba.',
    success: 'Mensagem de cobrança salva.',
  },
  loyalty: {
    label: 'Salvar cartão fidelidade',
    savingLabel: 'Salvando cartão…',
    hint: 'Grava só as regras do cartão desta aba. Pix e loja têm botões próprios.',
    success: 'Cartão fidelidade salvo e aplicado nas próximas compras.',
  },
};

// Tokens locais de componente: um único lugar para manter ritmo, foco e alvo de toque.
const labelClass = 'mb-1 block text-xs font-semibold text-slate-700';
const fieldClass = 'min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 transition-colors focus-visible:border-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/25';
const primaryButtonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 active:bg-emerald-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600';
const secondaryButtonClass = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600';
const dangerButtonClass = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 transition-colors hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600';
const quietButtonClass = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-xs font-medium text-slate-600 transition-colors hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-slate-600';
const DEFAULT_COLORS = { primary: '#047857', secondary: '#f59e0b' };

type Feedback = { type: 'success' | 'error'; text: string };

function InlineFeedback({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null;
  return (
    <div
      role={feedback.type === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm ${
        feedback.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900'
      }`}
    >
      {feedback.type === 'success'
        ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
      <span>{feedback.text}</span>
    </div>
  );
}

function UnsavedNotice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Selo único de rascunho: toda prévia avisa do mesmo jeito, no mesmo lugar. */
function DraftBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
      <AlertCircle className="h-3 w-3" aria-hidden="true" />
      Prévia do rascunho
    </span>
  );
}

function SectionHeader({ icon: Icon, title, description, action }: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className={`flex gap-3 border-b border-slate-100 pb-3 ${action ? 'items-start justify-between' : 'items-center'}`}>
      <div className="flex items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
        <div>
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

function SettingsField({ id, label, hint, className = '', children }: {
  id: string;
  label: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Único bloco de salvamento da tela: feedback, estado pendente e ação ficam juntos. */
function SaveBar({ feedback, hasChanges, disabled = false, saving, saveLabel, savingLabel, hint, onSave }: {
  feedback: Feedback | null;
  hasChanges: boolean;
  disabled?: boolean;
  saving: boolean;
  saveLabel: string;
  savingLabel: string;
  hint: string;
  onSave: () => void;
}) {
  return (
    <div className="space-y-3 border-t border-slate-200 pt-4">
      <InlineFeedback feedback={feedback} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className={`text-xs ${hasChanges ? 'font-medium text-amber-900' : 'text-slate-500'}`}>
          {hasChanges ? hint : 'Nada pendente nesta aba.'}
        </p>
        <button type="button" onClick={onSave} disabled={saving || !hasChanges || disabled} aria-busy={saving} className={primaryButtonClass}>
          <Save className="h-4 w-4" aria-hidden="true" />
          {saving ? savingLabel : saveLabel}
        </button>
      </div>
    </div>
  );
}

const TEMPLATE_VARS: Array<{ token: string; label: string }> = [
  { token: '{cliente}', label: 'Nome do cliente' },
  { token: '{valor}', label: 'Valor devido' },
  { token: '{chave_pix}', label: 'Chave Pix' },
  { token: '{copia_e_cola}', label: 'Pix Copia e Cola' },
  { token: '{loja}', label: 'Nome da loja' },
  { token: '{resumo}', label: 'Itens retirados' },
];

async function resizeLogoFile(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
      el.src = objectUrl;
    });

    const maxSide = 256;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const targetW = Math.max(1, Math.round(img.width * scale));
    const targetH = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Falha ao processar imagem.');
    ctx.drawImage(img, 0, 0, targetW, targetH);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Reaplica o valor do servidor só quando não há rascunho pendente,
 * para uma atualização de fundo nunca apagar o que está sendo digitado.
 */
function useServerSync<T>(serverValue: T | null, isDirty: () => boolean, apply: (value: T) => void) {
  const isDirtyRef = useRef(isDirty);
  const applyRef = useRef(apply);
  isDirtyRef.current = isDirty;
  applyRef.current = apply;

  useEffect(() => {
    if (!serverValue || isDirtyRef.current()) return;
    applyRef.current(serverValue);
  }, [serverValue]);
}

export function SettingsView({ settings, loyaltySettings, products, onSettingsUpdated, onLoyaltySettingsUpdated }: SettingsViewProps) {
  const [activeSection, setActiveSection] = useState<SettingsTabId>('store');
  const [form, setForm] = useState<SettingsFormValues>(() => settingsToFormValues(settings));
  const [loyaltyDraft, setLoyaltyDraft] = useState<LoyaltySettings>(loyaltySettings ?? DEFAULT_LOYALTY);
  const [loyaltyPreviewUrl, setLoyaltyPreviewUrl] = useState('');
  // Um estado só para as quatro abas: o feedback sempre aparece na aba que salvou.
  const [savingTab, setSavingTab] = useState<SaveTabId | null>(null);
  const [feedback, setFeedback] = useState<{ tab: SaveTabId; message: Feedback } | null>(null);
  const [previewCardUrl, setPreviewCardUrl] = useState<string>('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordFeedback, setPasswordFeedback] = useState<Feedback | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const visibleTabs = useMemo(
    () => (import.meta.env.PROD ? TABS : TABS.filter((tab) => tab.id !== 'security')),
    []
  );

  const formValues: SettingsFormValues = form;

  // Uma única payload alimenta a prévia; cada seção salva a sua versão escopada.
  const settingsPayload = useMemo(() => buildSettingsPayload(formValues, settings), [formValues, settings]);

  // Uma fonte só de "tem alteração pendente?" por aba: alimenta abas, avisos e rodapés.
  const hasChangesByTab: Record<SaveTabId, boolean> = useMemo(
    () => ({
      store: hasUnsavedSectionChanges(settings, formValues, 'store'),
      pix: hasUnsavedSectionChanges(settings, formValues, 'pix'),
      billing: hasUnsavedSectionChanges(settings, formValues, 'billing'),
      loyalty: hasUnsavedLoyaltyChanges(loyaltySettings, loyaltyDraft),
    }),
    [settings, formValues, loyaltySettings, loyaltyDraft]
  );

  const hasAnyChanges = Object.values(hasChangesByTab).some(Boolean);
  const hasAnyChangesRef = useRef(hasAnyChanges);
  hasAnyChangesRef.current = hasAnyChanges;

  // Atualização do servidor em segundo plano não pode apagar o que está sendo digitado.
  useServerSync(settings, () => hasAnyChangesRef.current, (next) => setForm(settingsToFormValues(next)));
  useServerSync(loyaltySettings, () => hasChangesByTab.loyalty, (next) => setLoyaltyDraft(next));

  useEffect(() => {
    if (!hasAnyChanges) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [hasAnyChanges]);

  const draftSettings: StoreSettings = useMemo(
    () => ({ id: settings?.id ?? 1, ...settingsPayload, updated_at: settings?.updated_at ?? new Date().toISOString() }),
    [settings, settingsPayload]
  );

  const normalizedKey = useMemo(() => normalizePixKey(formValues.pixKey, formValues.pixKeyType), [formValues.pixKey, formValues.pixKeyType]);

  const samplePayload = useMemo(
    () => normalizedKey
      ? buildPixPayload({
          pixKey: normalizedKey,
          keyType: formValues.pixKeyType,
          beneficiaryName: draftSettings.pix_beneficiary_name,
          city: draftSettings.pix_city,
          amountCents: 2450,
          txid: 'EXEMPLO',
        })
      : '',
    [normalizedKey, formValues.pixKeyType, draftSettings.pix_beneficiary_name, draftSettings.pix_city]
  );

  const sampleMessage = useMemo(
    () =>
      buildBillingMessage({
        settings: draftSettings,
        clientName: 'Ana Paula Silva',
        amountCents: 2450,
        summaryLines: ['- 1× Suco de Maracujá (R$ 7,00)', '- 1× Vitamina de Morango (R$ 9,00)', '- 1× Trufa de Ninho com Nutella (R$ 5,50)'],
        pixCopyPaste: samplePayload,
      }),
    [draftSettings, samplePayload]
  );

  useEffect(() => {
    let active = true;
    generatePixBillingCardImage({
      storeName: draftSettings.store_name,
      brandPrimaryColor: draftSettings.brand_primary_color,
      logoDataUrl: draftSettings.logo_data_url,
      clientName: 'Ana Paula Silva',
      amountCents: 2450,
      pixKey: draftSettings.pix_key,
      pixPayload: samplePayload,
      summaryLines: ['1× Suco de Maracujá · 1× Vitamina de Morango'],
    })
      .then(({ dataUrl }) => {
        if (active) setPreviewCardUrl(dataUrl);
      })
      .catch(() => {
        if (active) setPreviewCardUrl('');
      });
    return () => {
      active = false;
    };
  }, [draftSettings, samplePayload]);

  const updateForm = (patch: Partial<SettingsFormValues>) => {
    setForm((current) => ({ ...current, ...patch }));
    setFeedback(null);
  };

  const updateLoyalty = (patch: Partial<LoyaltySettings>) => {
    setLoyaltyDraft((current) => ({ ...current, ...patch }));
    setFeedback(null);
  };

  const handleLogoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    try {
      const resized = await resizeLogoFile(file);
      updateForm({ logoDataUrl: resized });
    } catch (err) {
      setFeedback({ tab: 'store', message: { type: 'error', text: (err as Error).message } });
    } finally {
      e.target.value = '';
    }
  };

  // Uma única rotina de salvamento para as quatro abas; muda só a payload.
  const handleSave = async (tab: SaveTabId) => {
    setSavingTab(tab);
    setFeedback(null);
    try {
      if (tab === 'loyalty') {
        const updated = await api.updateLoyaltySettings({
          enabled: loyaltyDraft.enabled,
          mode: loyaltyDraft.mode,
          card_title: loyaltyDraft.card_title,
          card_message: loyaltyDraft.card_message,
          card_color: loyaltyDraft.card_color,
          product_id: loyaltyDraft.product_id,
          product_quantity: loyaltyDraft.product_quantity,
          reward_quantity: loyaltyDraft.reward_quantity,
          purchase_threshold: loyaltyDraft.purchase_threshold,
          reward_credits: loyaltyDraft.reward_credits,
          threshold_cents: loyaltyDraft.threshold_cents,
          reward_label: loyaltyDraft.reward_label,
        });
        setLoyaltyDraft(updated);
        onLoyaltySettingsUpdated(updated);
        setFeedback({
          tab,
          message: { type: 'success', text: updated.enabled ? SAVE_COPY.loyalty.success : 'Cartão fidelidade desativado.' },
        });
      } else {
        const updated = await api.updateSettings(buildSectionPayload(formValues, settings, tab));
        onSettingsUpdated(updated);
        setForm((current) => mergeSectionFromSaved(current, updated, tab));
        setFeedback({ tab, message: { type: 'success', text: SAVE_COPY[tab].success } });
      }
    } catch (err) {
      setFeedback({ tab, message: { type: 'error', text: (err as Error).message } });
    } finally {
      setSavingTab(null);
    }
  };

  useEffect(() => {
    let active = true;
    const previewProgress: LoyaltyProgress = loyaltyDraft.mode === 'value'
      ? {
          mode: 'value', total_purchases: 2, total_product_units: 0,
          total_cents: Math.round(loyaltyDraft.threshold_cents * 0.78), progress: Math.round(loyaltyDraft.threshold_cents * 0.78),
          target: loyaltyDraft.threshold_cents, rewards: 0, redeemed: 0, available: 0, credits: 0,
          product_name: '', reward_label: loyaltyDraft.reward_label,
        }
      : loyaltyDraft.mode === 'product'
        ? { mode: 'product', total_purchases: 2, total_product_units: 2, total_cents: 0, progress: Math.min(2, loyaltyDraft.product_quantity - 1), target: loyaltyDraft.product_quantity, rewards: 0, redeemed: 0, available: 0, credits: 0, product_name: products.find((product) => product.id === loyaltyDraft.product_id)?.name ?? 'Produto', reward_label: '' }
        : { mode: 'general', total_purchases: 2, total_product_units: 0, total_cents: 0, progress: Math.min(2, loyaltyDraft.purchase_threshold - 1), target: loyaltyDraft.purchase_threshold, rewards: 0, redeemed: 0, available: 0, credits: 0, product_name: '', reward_label: '' };
    generateLoyaltyCardImage({ config: loyaltyDraft, progress: previewProgress, customerName: 'Nome do cliente', storeName: formValues.storeName || 'Sua loja', logoDataUrl: formValues.logoDataUrl, pixKey: formValues.pixKey, pixKeyType: formValues.pixKeyType })
      .then((url) => { if (active) setLoyaltyPreviewUrl(url); })
      .catch(() => { if (active) setLoyaltyPreviewUrl(''); });
    return () => { active = false; };
  }, [loyaltyDraft, products, formValues.storeName, formValues.logoDataUrl, formValues.pixKey, formValues.pixKeyType]);

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setChangingPassword(true);
    setPasswordFeedback(null);
    try {
      await api.changePassword({ current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordFeedback({ type: 'success', text: 'Senha alterada. Use a nova senha no próximo login.' });
    } catch (err) {
      setPasswordFeedback({ type: 'error', text: (err as Error).message });
    } finally {
      setChangingPassword(false);
    }
  };

  const selectedTypeHint = KEY_TYPE_OPTIONS.find((o) => o.value === formValues.pixKeyType)?.hint ?? '';
  // Sem produto/meta válida a promoção não tem como valer: o botão avisa em vez de falhar.
  const loyaltyBlocked = Boolean(loyaltyDraft.enabled)
    && ((loyaltyDraft.mode === 'product' && !loyaltyDraft.product_id)
      || (loyaltyDraft.mode === 'value' && loyaltyDraft.threshold_cents < 100));
  const changesByTab: Record<SettingsTabId, boolean> = { ...hasChangesByTab, security: false };

  const feedbackFor = (tab: SaveTabId): Feedback | null => (feedback?.tab === tab ? feedback.message : null);

  // Um único modelo de aviso e de rodapé de salvamento, repetido nas quatro abas.
  const unsavedNotice = (tab: SaveTabId) =>
    hasChangesByTab[tab] ? (
      <UnsavedNotice>
        Alterações não salvas nesta aba. Use “{SAVE_COPY[tab].label}”, no fim desta aba, para gravar.
      </UnsavedNotice>
    ) : null;

  const sectionSaveBar = (tab: SaveTabId, disabled = false) => (
    <SaveBar
      feedback={feedbackFor(tab)}
      hasChanges={hasChangesByTab[tab]}
      disabled={disabled}
      saving={savingTab === tab}
      saveLabel={SAVE_COPY[tab].label}
      savingLabel={SAVE_COPY[tab].savingLabel}
      hint={SAVE_COPY[tab].hint}
      onSave={() => handleSave(tab)}
    />
  );

  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="Seções da gestão da loja" className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-2 sm:grid-cols-3 lg:grid-cols-5">
        {visibleTabs.map(({ id, label, compactLabel, icon: Icon }) => {
          const isActive = activeSection === id;
          const isDirty = changesByTab[id];
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={isActive}
              aria-controls={`settings-panel-${id}`}
              aria-label={isDirty ? `${label} (alterações não salvas)` : label}
              onClick={() => setActiveSection(id)}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 sm:text-sm ${isActive ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span className="sm:hidden">{compactLabel}</span>
              <span className="hidden sm:inline">{label}</span>
              {isDirty && <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${isActive ? 'bg-amber-300' : 'bg-amber-500'}`} />}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Settings Form */}
        <div className={`${activeSection === 'loyalty' || activeSection === 'pix' ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-6`}>
          {/* Store Identity & Logo */}
          {activeSection === 'store' && <section
            role="tabpanel"
            id="settings-panel-store"
            aria-labelledby="settings-tab-store"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5"
          >
            <SectionHeader
              icon={Store}
              title="Identidade e logotipo da loja"
              action={
                <button
                  type="button"
                  onClick={() => updateForm({ brandPrimaryColor: DEFAULT_COLORS.primary, brandSecondaryColor: DEFAULT_COLORS.secondary })}
                  disabled={formValues.brandPrimaryColor === DEFAULT_COLORS.primary && formValues.brandSecondaryColor === DEFAULT_COLORS.secondary}
                  className={quietButtonClass}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Restaurar cores
                </button>
              }
            />

            {unsavedNotice('store')}

            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="w-20 h-20 rounded-2xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                {formValues.logoDataUrl ? (
                  <img src={formValues.logoDataUrl} alt="Logo da loja" className="w-full h-full object-contain p-1.5" />
                ) : (
                  <Store className="w-8 h-8 text-emerald-700" />
                )}
              </div>

              <div className="space-y-2 flex-1">
                <p className="text-xs text-slate-600 leading-relaxed">
                  A logo aparece no cabeçalho do sistema e no topo da imagem de cobrança Pix gerada para os clientes.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={handleLogoUpload}
                    className="hidden"
                  />
                  <button type="button" onClick={() => fileInputRef.current?.click()} className={secondaryButtonClass}>
                    <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                    {formValues.logoDataUrl ? 'Trocar logo' : 'Enviar logo'}
                  </button>
                  {formValues.logoDataUrl && (
                    <button type="button" onClick={() => updateForm({ logoDataUrl: '' })} className={dangerButtonClass}>
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Remover
                    </button>
                  )}
                </div>
              </div>
            </div>

            <SettingsField
              id="store-name"
              label="Nome da loja"
              hint="Deixe em branco para manter o nome salvo. Aparece no cabeçalho e nas mensagens de cobrança."
            >
              <input
                id="store-name"
                type="text"
                value={formValues.storeName}
                onChange={(e) => updateForm({ storeName: e.target.value })}
                placeholder="Ex.: Minhoca Lanches"
                className={fieldClass}
              />
            </SettingsField>

            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Cores da loja</h3>
                <p className="mt-0.5 text-xs text-slate-500">A cor principal personaliza a interface; a secundária destaca o cabeçalho.</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
                  <span><span className="block text-xs font-semibold text-slate-700">Cor principal</span><span className="font-mono text-[11px] text-slate-500">{formValues.brandPrimaryColor}</span></span>
                  <input aria-label="Cor principal da loja" type="color" value={formValues.brandPrimaryColor} onChange={(e) => updateForm({ brandPrimaryColor: e.target.value })} className="h-9 w-12 cursor-pointer rounded-md border-0 bg-transparent p-0" />
                </label>
                <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
                  <span><span className="block text-xs font-semibold text-slate-700">Cor secundária</span><span className="font-mono text-[11px] text-slate-500">{formValues.brandSecondaryColor}</span></span>
                  <input aria-label="Cor secundária da loja" type="color" value={formValues.brandSecondaryColor} onChange={(e) => updateForm({ brandSecondaryColor: e.target.value })} className="h-9 w-12 cursor-pointer rounded-md border-0 bg-transparent p-0" />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-3">
                <span style={{ backgroundColor: formValues.brandPrimaryColor }} className="rounded-lg px-3 py-2 text-xs font-semibold text-white">Botão da loja</span>
                <div style={{ boxShadow: `inset 0 -3px 0 ${formValues.brandSecondaryColor}` }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">Prévia do cabeçalho</div>
              </div>
            </div>

            {sectionSaveBar('store')}
          </section>}

          {/* Pix Configuration */}
          {activeSection === 'pix' && <section
            role="tabpanel"
            id="settings-panel-pix"
            aria-labelledby="settings-tab-pix"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
          >
            <SectionHeader icon={QrCode} title="Configuração da chave Pix" />

            {unsavedNotice('pix')}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <SettingsField id="pix-key-type" label="Tipo de chave Pix">
                <select
                  id="pix-key-type"
                  value={formValues.pixKeyType}
                  onChange={(e) => updateForm({ pixKeyType: e.target.value as PixKeyType })}
                  className={fieldClass}
                >
                  {KEY_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </SettingsField>

              <SettingsField id="pix-key" label="Sua chave Pix">
                <input
                  id="pix-key"
                  type="text"
                  value={formValues.pixKey}
                  onChange={(e) => updateForm({ pixKey: e.target.value })}
                  placeholder={selectedTypeHint}
                  className={`${fieldClass} font-mono`}
                />
              </SettingsField>
            </div>

            {formValues.pixKey.trim() && (
              <p className="text-xs text-slate-500">
                Chave que vai no QR Code e no copia e cola:{' '}
                <span className="font-mono font-semibold text-slate-800">{normalizedKey}</span>
              </p>
            )}

            <SettingsField
              id="store-whatsapp"
              label="WhatsApp da loja (com DDD)"
              hint="Usado no botão “Enviar comprovante” da página de pedidos. Deixe em branco para remover o número."
            >
              <input
                id="store-whatsapp"
                type="tel"
                inputMode="numeric"
                value={formValues.whatsappPhone}
                onChange={(e) => updateForm({ whatsappPhone: e.target.value })}
                placeholder="85999990000"
                className={`${fieldClass} font-mono`}
              />
            </SettingsField>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <SettingsField
                id="pix-beneficiary"
                label="Nome do recebedor (até 25 caracteres)"
                hint="Aparece no comprovante do cliente. Ex.: MINHOCA LANCHES."
              >
                <input
                  id="pix-beneficiary"
                  type="text"
                  maxLength={25}
                  value={formValues.beneficiaryName}
                  onChange={(e) => updateForm({ beneficiaryName: e.target.value })}
                  placeholder="Ex.: MINHOCA LANCHES"
                  className={fieldClass}
                />
              </SettingsField>
              <SettingsField id="pix-city" label="Cidade do recebedor" hint="Só a cidade, sem estado.">
                <input
                  id="pix-city"
                  type="text"
                  maxLength={15}
                  value={formValues.city}
                  onChange={(e) => updateForm({ city: e.target.value })}
                  placeholder="Ex.: FORTALEZA"
                  className={fieldClass}
                />
              </SettingsField>
            </div>

            {sectionSaveBar('pix')}
          </section>}

          {/* Loyalty Program */}
          {activeSection === 'loyalty' && <section
            role="tabpanel"
            id="settings-panel-loyalty"
            aria-labelledby="settings-tab-loyalty"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
          >
            <SectionHeader
              icon={Gift}
              title="Cartão fidelidade"
              description="Configure a regra e a imagem que será atualizada nas compras."
              action={
                <label className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
                  <input type="checkbox" checked={Boolean(loyaltyDraft.enabled)} onChange={(e) => updateLoyalty({ enabled: e.target.checked ? 1 : 0 })} className="h-4 w-4 accent-emerald-700" />
                  Ativar
                </label>
              }
            />

            {unsavedNotice('loyalty')}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <SettingsField id="loyalty-mode" label="Tipo de fidelidade">
                <select id="loyalty-mode" value={loyaltyDraft.mode} onChange={(e) => updateLoyalty({ mode: e.target.value as LoyaltySettings['mode'] })} className={fieldClass}>
                  <option value="product">Por produto</option>
                  <option value="general">Por compras gerais</option>
                  <option value="value">Por valor (R$)</option>
                </select>
              </SettingsField>
              <div>
                <label htmlFor="loyalty-color" className={labelClass}>Cor principal do cartão</label>
                <div className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3">
                  <input id="loyalty-color" type="color" value={loyaltyDraft.card_color} onChange={(e) => updateLoyalty({ card_color: e.target.value })} className="h-9 w-12 cursor-pointer border-0 bg-transparent p-0" />
                  <span className="font-mono text-xs text-slate-600">{loyaltyDraft.card_color}</span>
                </div>
              </div>
              <SettingsField id="loyalty-title" label="Título do cartão">
                <input id="loyalty-title" maxLength={48} value={loyaltyDraft.card_title} onChange={(e) => updateLoyalty({ card_title: e.target.value })} className={fieldClass} placeholder="Ex.: Clube do Cuscuz" />
              </SettingsField>
              <SettingsField id="loyalty-message" label="Mensagem no cartão">
                <input id="loyalty-message" maxLength={120} value={loyaltyDraft.card_message} onChange={(e) => updateLoyalty({ card_message: e.target.value })} className={fieldClass} placeholder="Ex.: Obrigado por comprar com a gente!" />
              </SettingsField>
            </div>

            {loyaltyDraft.mode === 'product' ? (
              <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-4 space-y-3">
                <p className="text-xs font-semibold text-emerald-950">Exemplo: compre X unidades do produto escolhido e ganhe Y de recompensa.</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <SettingsField id="loyalty-product" label="Produto da promoção" className="sm:col-span-3">
                    <select id="loyalty-product" value={loyaltyDraft.product_id ?? ''} onChange={(e) => updateLoyalty({ product_id: e.target.value ? Number(e.target.value) : null })} className={fieldClass}>
                      <option value="">Selecione um produto</option>
                      {products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
                    </select>
                  </SettingsField>
                  <SettingsField id="loyalty-product-quantity" label="A cada quantas unidades?">
                    <input id="loyalty-product-quantity" type="number" min={1} max={10000} value={loyaltyDraft.product_quantity} onChange={(e) => updateLoyalty({ product_quantity: Number(e.target.value) })} className={fieldClass} />
                  </SettingsField>
                  <SettingsField id="loyalty-reward-quantity" label="Quantas ganha?">
                    <input id="loyalty-reward-quantity" type="number" min={1} max={10000} value={loyaltyDraft.reward_quantity} onChange={(e) => updateLoyalty({ reward_quantity: Number(e.target.value) })} className={fieldClass} />
                  </SettingsField>
                </div>
              </div>
            ) : loyaltyDraft.mode === 'value' ? (
              <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-4 space-y-3">
                <p className="text-xs font-semibold text-emerald-950">O valor das compras do cliente acumula sozinho. Ao atingir a meta, uma recompensa fica disponível para entrega no cartão dele.</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <SettingsField id="loyalty-threshold" label="A cada quanto em compras?">
                    <input
                      id="loyalty-threshold"
                      inputMode="decimal"
                      value={centsToInput(loyaltyDraft.threshold_cents)}
                      onChange={(e) => updateLoyalty({ threshold_cents: parseBRLToCents(e.target.value) })}
                      className={fieldClass}
                      placeholder="70,00"
                    />
                  </SettingsField>
                  <SettingsField id="loyalty-reward-label" label="Recompensa ganha">
                    <input id="loyalty-reward-label" maxLength={40} value={loyaltyDraft.reward_label} onChange={(e) => updateLoyalty({ reward_label: e.target.value })} className={fieldClass} placeholder="Ex.: 1 lanche" />
                  </SettingsField>
                </div>
                <p className="text-[11px] text-emerald-900/70">Exemplo: com R$ 70,00 de meta e R$ 55,00 acumulados, falta R$ 15,00. Compras canceladas não entram na conta.</p>
                {loyaltyDraft.threshold_cents < 100 && <p role="alert" className="text-[11px] text-red-700">Informe uma meta de pelo menos R$ 1,00.</p>}
              </div>
            ) : (
              <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-4 space-y-3">
                <p className="text-xs font-semibold text-emerald-950">Defina quantas compras contam para liberar créditos.</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <SettingsField id="loyalty-purchase-threshold" label="A cada quantas compras?">
                    <input id="loyalty-purchase-threshold" type="number" min={1} max={10000} value={loyaltyDraft.purchase_threshold} onChange={(e) => updateLoyalty({ purchase_threshold: Number(e.target.value) })} className={fieldClass} />
                  </SettingsField>
                  <SettingsField id="loyalty-reward-credits" label="Quantos créditos ganha?">
                    <input id="loyalty-reward-credits" type="number" min={1} max={10000} value={loyaltyDraft.reward_credits} onChange={(e) => updateLoyalty({ reward_credits: Number(e.target.value) })} className={fieldClass} />
                  </SettingsField>
                </div>
              </div>
            )}

            {sectionSaveBar('loyalty', loyaltyBlocked)}
          </section>}

          {/* Billing Message Template */}
          {activeSection === 'billing' && <section
            role="tabpanel"
            id="settings-panel-billing"
            aria-labelledby="settings-tab-billing"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
          >
            <SectionHeader
              icon={CheckCircle2}
              title="Mensagem padrão de cobrança"
              description="Texto enviado no botão de cobrança pelo WhatsApp."
              action={
                <button
                  type="button"
                  onClick={() => updateForm({ template: DEFAULT_BILLING_TEMPLATE })}
                  disabled={!formValues.template.trim() || formValues.template.trim() === DEFAULT_BILLING_TEMPLATE.trim()}
                  className={quietButtonClass}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Restaurar mensagem
                </button>
              }
            />

            {unsavedNotice('billing')}

            <div className="flex flex-wrap gap-1.5">
              {TEMPLATE_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => updateForm({ template: `${formValues.template}${formValues.template.endsWith(' ') || formValues.template.endsWith('\n') || !formValues.template ? '' : ' '}${v.token}` })}
                  className="inline-flex min-h-11 items-center rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                >
                  + {v.label}
                </button>
              ))}
            </div>

            <label htmlFor="billing-template" className="sr-only">Mensagem padrão de cobrança</label>
            <textarea
              id="billing-template"
              rows={8}
              value={formValues.template}
              onChange={(e) => updateForm({ template: e.target.value })}
              className={`${fieldClass} leading-relaxed`}
            />

            {sectionSaveBar('billing')}
          </section>}

          {activeSection === 'security' && (
            <section
              role="tabpanel"
              id="settings-panel-security"
              aria-labelledby="settings-tab-security"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
            >
              <SectionHeader icon={KeyRound} title="Segurança da conta" description="Altere a senha usada para entrar no sistema." />
              <form onSubmit={handleChangePassword} className="space-y-3.5">
                <SettingsField id="current-password" label="Senha atual">
                  <input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={fieldClass} />
                </SettingsField>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <SettingsField id="new-password" label="Nova senha" hint="Mínimo de 12 caracteres.">
                    <input id="new-password" type="password" autoComplete="new-password" minLength={12} required value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={fieldClass} />
                  </SettingsField>
                  <SettingsField id="confirm-password" label="Confirme a nova senha">
                    <input id="confirm-password" type="password" autoComplete="new-password" minLength={12} required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={fieldClass} />
                  </SettingsField>
                </div>
                <InlineFeedback feedback={passwordFeedback} />
                <div className="flex justify-end">
                  <button type="submit" disabled={changingPassword || newPassword.length < 12 || newPassword !== confirmPassword} className={primaryButtonClass}>
                    {changingPassword ? 'Alterando senha…' : 'Alterar senha'}
                  </button>
                </div>
              </form>
            </section>
          )}
        </div>

        {/* Right: Live Preview of Card Image + Message */}
        {(activeSection === 'loyalty' || activeSection === 'pix') && <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-20">
          {activeSection === 'loyalty' && <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Prévia do cartão fidelidade</h3>
              {hasChangesByTab.loyalty && <DraftBadge />}
            </div>
            {loyaltyPreviewUrl ? <img src={loyaltyPreviewUrl} alt="Prévia do cartão fidelidade" className="mx-auto h-auto max-h-[75vh] w-auto max-w-full rounded-xl border border-slate-200" /> : <div className="h-36 animate-pulse rounded-xl bg-slate-100" />}
            <p className="text-xs text-slate-500">A imagem de cada cliente acompanha o progresso das compras registradas.</p>
          </div>}
          {activeSection === 'pix' && <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Prévia da imagem de cobrança Pix</h3>
              <div className="flex items-center gap-2">
                {hasChangesByTab.pix && <DraftBadge />}
                <span className="text-xs text-slate-500 font-mono tabular-nums">Exemplo R$ 24,50</span>
              </div>
            </div>

            {previewCardUrl ? (
              <div className="rounded-2xl overflow-hidden border border-slate-200 bg-slate-50">
                <img
                  src={previewCardUrl}
                  alt="Prévia do cartão QR Code Pix"
                  className="w-full h-auto block"
                />
              </div>
            ) : (
              <div className="h-64 rounded-2xl bg-slate-100 flex items-center justify-center text-xs text-slate-500">
                Gerando prévia...
              </div>
            )}

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-slate-700">Prévia da mensagem com Pix Copia e Cola</p>
              <pre className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 whitespace-pre-wrap break-all font-sans leading-relaxed max-h-56 overflow-y-auto">
                {sampleMessage}
              </pre>
            </div>
          </div>}
        </div>}
      </div>
    </div>
  );
}
