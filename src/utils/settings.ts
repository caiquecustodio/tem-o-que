import type { LoyaltySettings, PixKeyType, StoreSettings } from '../types';
import { DEFAULT_BILLING_TEMPLATE } from './pix';

/** Seções da tela que gravam em /api/settings. Fidelidade e senha têm rotas próprias. */
export type SettingsSectionId = 'store' | 'pix' | 'billing';

/** Estado editável da tela: um objeto só, para não repetir um useState por campo. */
export interface SettingsFormValues {
  storeName: string;
  logoDataUrl: string;
  pixKey: string;
  pixKeyType: PixKeyType;
  beneficiaryName: string;
  city: string;
  whatsappPhone: string;
  template: string;
  brandPrimaryColor: string;
  brandSecondaryColor: string;
}

export type SettingsPayload = Omit<StoreSettings, 'id' | 'updated_at'>;

const onlyDigits = (value: unknown): string => String(value ?? '').replace(/\D/g, '').slice(0, 15);

/** Um único lugar converte o servidor em formulário (montagem inicial e ressincronização). */
export function settingsToFormValues(settings: StoreSettings | null): SettingsFormValues {
  return {
    storeName: settings?.store_name ?? '',
    logoDataUrl: settings?.logo_data_url ?? '',
    pixKey: settings?.pix_key ?? '',
    pixKeyType: settings?.pix_key_type ?? 'auto',
    beneficiaryName: settings?.pix_beneficiary_name ?? '',
    city: settings?.pix_city ?? '',
    whatsappPhone: settings?.whatsapp_phone ?? '',
    template: settings?.billing_message_template || DEFAULT_BILLING_TEMPLATE,
    brandPrimaryColor: settings?.brand_primary_color || '#047857',
    brandSecondaryColor: settings?.brand_secondary_color || '#f59e0b',
  };
}

interface FieldSpec {
  formKey: keyof SettingsFormValues;
  /** Compara o valor digitado com o que está salvo. Campo em branco = "manter o salvo". */
  isDirty: (previous: StoreSettings, values: SettingsFormValues) => boolean;
}

const FIELD_SPECS: Record<keyof SettingsPayload, FieldSpec> = {
  store_name: {
    formKey: 'storeName',
    isDirty: (previous, values) =>
      values.storeName.trim() !== '' && values.storeName.trim() !== (previous.store_name ?? '').trim(),
  },
  logo_data_url: {
    formKey: 'logoDataUrl',
    isDirty: (previous, values) => values.logoDataUrl !== (previous.logo_data_url ?? ''),
  },
  pix_key: {
    formKey: 'pixKey',
    isDirty: (previous, values) => values.pixKey.trim() !== (previous.pix_key ?? '').trim(),
  },
  pix_key_type: {
    formKey: 'pixKeyType',
    isDirty: (previous, values) => values.pixKeyType !== (previous.pix_key_type ?? 'auto'),
  },
  pix_beneficiary_name: {
    formKey: 'beneficiaryName',
    isDirty: (previous, values) =>
      values.beneficiaryName.trim() !== '' &&
      values.beneficiaryName.trim() !== (previous.pix_beneficiary_name ?? '').trim(),
  },
  pix_city: {
    formKey: 'city',
    isDirty: (previous, values) =>
      values.city.trim() !== '' && values.city.trim() !== (previous.pix_city ?? '').trim(),
  },
  whatsapp_phone: {
    formKey: 'whatsappPhone',
    isDirty: (previous, values) => onlyDigits(values.whatsappPhone) !== onlyDigits(previous.whatsapp_phone),
  },
  billing_message_template: {
    formKey: 'template',
    isDirty: (previous, values) =>
      (values.template.trim() || DEFAULT_BILLING_TEMPLATE) !==
      ((previous.billing_message_template ?? '').trim() || DEFAULT_BILLING_TEMPLATE),
  },
  brand_primary_color: {
    formKey: 'brandPrimaryColor',
    isDirty: (previous, values) => values.brandPrimaryColor !== (previous.brand_primary_color ?? ''),
  },
  brand_secondary_color: {
    formKey: 'brandSecondaryColor',
    isDirty: (previous, values) => values.brandSecondaryColor !== (previous.brand_secondary_color ?? ''),
  },
};

export const SECTION_FIELDS: Record<SettingsSectionId, ReadonlyArray<keyof SettingsPayload>> = {
  store: ['store_name', 'logo_data_url', 'brand_primary_color', 'brand_secondary_color'],
  pix: ['pix_key', 'pix_key_type', 'pix_beneficiary_name', 'pix_city', 'whatsapp_phone'],
  billing: ['billing_message_template'],
};

const ALL_FIELDS = Object.keys(FIELD_SPECS) as Array<keyof SettingsPayload>;

/**
 * Fonte única da payload usada na prévia. Os campos em branco herdam o valor salvo,
 * exceto Pix e telefone, que podem ser limpos de propósito.
 */
export function buildSettingsPayload(values: SettingsFormValues, previous: StoreSettings | null): SettingsPayload {
  const storeName = values.storeName.trim() || previous?.store_name?.trim() || 'Tem o quê?';

  return {
    store_name: storeName,
    logo_data_url: values.logoDataUrl,
    pix_key: values.pixKey.trim(),
    pix_key_type: values.pixKeyType,
    pix_beneficiary_name:
      values.beneficiaryName.trim() || previous?.pix_beneficiary_name?.trim() || storeName.toUpperCase().slice(0, 25),
    pix_city: values.city.trim() || previous?.pix_city?.trim() || 'SAO PAULO',
    whatsapp_phone: onlyDigits(values.whatsappPhone),
    billing_message_template: values.template.trim() || DEFAULT_BILLING_TEMPLATE,
    brand_primary_color: values.brandPrimaryColor,
    brand_secondary_color: values.brandSecondaryColor,
  };
}

/**
 * Cada aba salva só o que ela edita: os demais campos vão com o valor já salvo no servidor,
 * para um rascunho de outra aba nunca ser gravado sem querer.
 */
export function buildSectionPayload(
  values: SettingsFormValues,
  previous: StoreSettings | null,
  section: SettingsSectionId
): SettingsPayload {
  const payload = buildSettingsPayload(values, previous);
  const saved = SECTION_FIELDS[section];
  const scoped: Record<string, unknown> = { ...payload };

  for (const field of ALL_FIELDS) {
    if (saved.includes(field) || !previous) continue;
    const savedValue = previous[field];
    if (savedValue !== undefined) scoped[field] = savedValue;
  }

  return scoped as SettingsPayload;
}

export function hasUnsavedSectionChanges(
  previous: StoreSettings | null,
  values: SettingsFormValues,
  section: SettingsSectionId
): boolean {
  if (!previous) return false;
  return SECTION_FIELDS[section].some((field) => FIELD_SPECS[field].isDirty(previous, values));
}

/** Depois de gravar, adota o que o servidor devolveu apenas na seção salva. */
export function mergeSectionFromSaved(
  values: SettingsFormValues,
  saved: StoreSettings,
  section: SettingsSectionId
): SettingsFormValues {
  const savedValues = settingsToFormValues(saved);
  const next = { ...values };

  for (const field of SECTION_FIELDS[section]) {
    const key = FIELD_SPECS[field].formKey;
    (next as Record<string, unknown>)[key] = savedValues[key];
  }

  return next;
}

const LOYALTY_FIELDS: ReadonlyArray<keyof LoyaltySettings> = [
  'enabled',
  'mode',
  'card_title',
  'card_message',
  'card_color',
  'product_id',
  'product_quantity',
  'reward_quantity',
  'purchase_threshold',
  'reward_credits',
  'threshold_cents',
  'reward_label',
];

export function hasUnsavedLoyaltyChanges(previous: LoyaltySettings | null, draft: LoyaltySettings): boolean {
  if (!previous) return false;
  return LOYALTY_FIELDS.some((field) => String(previous[field] ?? '') !== String(draft[field] ?? ''));
}
