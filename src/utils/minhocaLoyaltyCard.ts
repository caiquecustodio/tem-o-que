/**
 * Cartão fidelidade com a identidade da Minhoca Lanches (modo "por valor").
 * A arte fixa (mascote, selo, ícones, rodapé) vem de public/loyalty/minhoca;
 * tudo que muda (cliente, valores, progresso, Pix) é desenhado aqui.
 * Coordenadas em pixels da arte original (1023 x 1536).
 */
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import '@fontsource/barlow-semi-condensed/latin-800.css';
import type { LoyaltyProgress, PixKeyType } from '../types';
import { formatBRL } from './format';

export interface MinhocaCardParams {
  progress: LoyaltyProgress;
  customerName: string;
  pixKey?: string;
  pixKeyType?: PixKeyType;
}

const WIDTH = 1023;
const HEIGHT = 1536;
const FONT = "'Barlow Semi Condensed', 'Arial Narrow', Arial, sans-serif";
const INK = '#2b1709';
const ORANGE = '#ee5a05';
const ORANGE_LINE = '#f7941d';
const CREAM = '#fcf0dc';
const PANEL = '#fdf3e1';
/** Regra da promoção da loja: teto do lanche entregue como brinde. */
export const REWARD_MAX_CENTS = 700;
const SEGMENT_COLORS = ['#ffc91f', '#ffc21b', '#ffb515', '#ff9f10', '#fb870b', '#f66d08', '#ee5506'];

const ART = ['header', 'badge', 'heart', 'person', 'wallet', 'gift', 'icon-bag', 'icon-coins', 'icon-gift', 'icon-x', 'pix', 'footer'] as const;
type Art = Record<(typeof ART)[number], HTMLImageElement>;

let artPromise: Promise<Art> | null = null;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Falha ao carregar ${src}`));
    image.src = src;
  });
}

function loadArt(): Promise<Art> {
  artPromise ??= Promise.all(ART.map(async (name) => [name, await loadImage(`/loyalty/minhoca/${name}.webp`)] as const))
    .then((entries) => Object.fromEntries(entries) as Art)
    .catch((error) => {
      artPromise = null; // permite tentar de novo quando a rede voltar
      throw error;
    });
  return artPromise;
}

type Part = [text: string, color: string];

interface TextOptions {
  x: number;
  y: number;
  size: number;
  maxWidth: number;
  weight?: 600 | 700 | 800;
  align?: 'left' | 'center';
}

/** Escreve trechos coloridos numa linha, reduzindo a fonte até caber em maxWidth. */
function drawText(ctx: CanvasRenderingContext2D, parts: Part[], { x, y, size, maxWidth, weight = 800, align = 'left' }: TextOptions) {
  const full = parts.map(([text]) => text).join('');
  ctx.font = `${weight} ${size}px ${FONT}`;
  const measured = ctx.measureText(full).width;
  if (measured > maxWidth) ctx.font = `${weight} ${(size * maxWidth) / measured}px ${FONT}`;
  let cursor = align === 'center' ? x - ctx.measureText(full).width / 2 : x;
  for (const [text, color] of parts) {
    ctx.fillStyle = color;
    ctx.fillText(text, cursor, y);
    cursor += ctx.measureText(text).width;
  }
}

function drawBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, fill: string, dashed = false) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.setLineDash(dashed ? [14, 9] : []);
  ctx.strokeStyle = ORANGE_LINE;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawLine(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width = 3) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function drawRibbon(ctx: CanvasRenderingContext2D, label: string, centerX: number, width: number) {
  const left = centerX - width / 2;
  const right = centerX + width / 2;
  ctx.beginPath();
  ctx.moveTo(left, 1148);
  ctx.lineTo(right, 1148);
  ctx.lineTo(right - 14, 1170);
  ctx.lineTo(right, 1192);
  ctx.lineTo(left, 1192);
  ctx.lineTo(left + 14, 1170);
  ctx.closePath();
  ctx.fillStyle = ORANGE;
  ctx.fill();
  drawText(ctx, [[label, '#fff']], { x: centerX, y: 1180, size: 29, maxWidth: width - 40, align: 'center' });
}

/** Três tracinhos que dão ênfase ao título do progresso. */
function drawSparks(ctx: CanvasRenderingContext2D, x: number, direction: 1 | -1) {
  for (const [dy, lift] of [[-14, -9], [0, 0], [14, 9]]) {
    drawLine(ctx, x, 948 + dy * 0.6, x + 20 * direction, 948 + dy * 0.6 + lift * 0.7, ORANGE_LINE, 4);
  }
}

function drawProgress(ctx: CanvasRenderingContext2D, art: Art, progress: LoyaltyProgress) {
  const target = Math.max(1, progress.target);
  const start = 83;
  const step = 109.7;
  const span = step * SEGMENT_COLORS.length;

  drawText(ctx, [['ACOMPANHE SEU PROGRESSO:', INK]], { x: 512, y: 958, size: 29, maxWidth: 370, align: 'center' });
  drawSparks(ctx, 308, -1);
  drawSparks(ctx, 716, 1);

  ctx.beginPath();
  ctx.roundRect(65, 978, 835, 58, 29);
  ctx.fillStyle = '#fffaf0';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.stroke();

  const filledWidth = span * Math.min(1, progress.progress / target);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(76, 988, 813, 38, 19);
  ctx.clip();
  SEGMENT_COLORS.forEach((color, index) => {
    const x = index === 0 ? 76 : start + index * step;
    const end = index === SEGMENT_COLORS.length - 1 ? 889 : start + (index + 1) * step;
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = color;
    ctx.fillRect(x, 988, end - x, 38);
    ctx.globalAlpha = 1;
    ctx.fillRect(x, 988, Math.max(0, Math.min(end, start + filledWidth) - x), 38);
    if (index > 0) drawLine(ctx, x, 988, x, 1026, '#fffaf0', 4);
  });
  ctx.restore();

  ctx.drawImage(art.gift, 842, 938);

  const tickLabel = (cents: number) => (cents / 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  for (let i = 0; i < SEGMENT_COLORS.length; i += 1) {
    const x = start + i * step;
    drawLine(ctx, x, 1040, x, 1048, INK);
    drawText(ctx, [[tickLabel((target * i) / SEGMENT_COLORS.length), INK]], { x, y: 1072, size: 27, maxWidth: 80, weight: 700, align: 'center' });
  }
  drawText(ctx, [[tickLabel(target), ORANGE]], { x: 894, y: 1097, size: 46, maxWidth: 120, align: 'center' });

  const missing = formatBRL(Math.max(0, target - progress.progress));
  const reward = progress.reward_label.replace(/^\d+\s*/, '').toUpperCase() || 'BRINDE';
  const message = progress.available > 0
    ? `${progress.available} PARA RETIRAR! FALTA ${missing} PARA O PRÓXIMO.`
    : `FALTA ${missing} PARA GANHAR SEU ${reward}!`;
  drawText(ctx, [[message, ORANGE]], { x: 478, y: 1111, size: 28, maxWidth: 700, align: 'center' });
}

function drawRules(ctx: CanvasRenderingContext2D, art: Art, rewardLabel: string) {
  drawRibbon(ctx, 'REGRAS:', 264, 228);
  const rules: Array<[HTMLImageElement, string, string]> = [
    [art['icon-bag'], 'Qualquer produto', 'do cardápio participa.'],
    [art['icon-coins'], 'As compras são', 'acumulativas.'],
    [art['icon-gift'], `Válido para ${rewardLabel}`, `de até ${formatBRL(REWARD_MAX_CENTS)}.`],
    [art['icon-x'], 'Não é cumulativo', 'com outras promoções.'],
  ];
  rules.forEach(([icon, first, second], index) => {
    const top = [1198, 1264, 1328, 1390][index];
    ctx.drawImage(icon, 60, top);
    const baseline = [1226, 1293, 1356, 1419][index];
    drawText(ctx, [[first, INK]], { x: 136, y: baseline, size: 26, maxWidth: 340, weight: 600 });
    drawText(ctx, [[second, INK]], { x: 136, y: baseline + 26, size: 26, maxWidth: 340, weight: 600 });
  });
}

function formatPixKey(key: string, type?: PixKeyType) {
  const digits = key.replace(/\D/g, '');
  if (type === 'cpf_cnpj' && digits.length === 11) return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return key;
}

function drawPayment(ctx: CanvasRenderingContext2D, art: Art, pixKey: string, pixKeyType?: PixKeyType) {
  drawRibbon(ctx, 'PAGAMENTO VIA', 749, 222);
  ctx.drawImage(art.pix, 606, 1200);
  drawText(ctx, [['CHAVE PIX:', ORANGE]], { x: 749, y: 1353, size: 42, maxWidth: 420, align: 'center' });
  const key = pixKey.trim() ? formatPixKey(pixKey.trim(), pixKeyType) : 'Consulte no balcão';
  drawText(ctx, [[key, INK]], { x: 749, y: 1416, size: 56, maxWidth: 440, align: 'center' });
}

export async function drawMinhocaLoyaltyCard({ progress, customerName, pixKey = '', pixKeyType }: MinhocaCardParams): Promise<string> {
  const [art] = await Promise.all([
    loadArt(),
    // A fonte é opcional: se falhar, o canvas usa a alternativa do sistema.
    Promise.all([600, 700, 800].map((weight) => document.fonts.load(`${weight} 32px 'Barlow Semi Condensed'`))).catch(() => undefined),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Não foi possível montar o cartão fidelidade.');

  ctx.beginPath();
  ctx.roundRect(0, 0, WIDTH, HEIGHT, 42);
  ctx.clip();
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.drawImage(art.header, 0, 0);
  ctx.drawImage(art.heart, 22, 500);

  const goal = formatBRL(progress.target);
  const rewardLabel = progress.reward_label || '1 lanche';
  drawText(ctx, [['A CADA ', INK], [goal, ORANGE], [' EM COMPRAS,', INK]], { x: 420, y: 533, size: 50, maxWidth: 635, align: 'center' });
  drawText(ctx, [['VOCÊ GANHA ', INK], [`${rewardLabel.toUpperCase()}!`, ORANGE]], { x: 406, y: 583, size: 54, maxWidth: 570, align: 'center' });

  drawBox(ctx, 54, 625, 942, 507, 30, PANEL);
  ctx.save();
  ctx.beginPath();
  ctx.arc(872, 547, 116, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(art.badge, 752, 432);
  ctx.restore();

  ctx.drawImage(art.person, 60, 648);
  drawText(ctx, [['CLIENTE:', INK]], { x: 149, y: 703, size: 44, maxWidth: 170 });
  drawLine(ctx, 325, 706, 806, 706, INK);
  drawText(ctx, [[customerName.trim().slice(0, 60), INK]], { x: 338, y: 697, size: 38, maxWidth: 455, weight: 700 });

  drawBox(ctx, 80, 738, 862, 172, 18, PANEL);
  ctx.drawImage(art.wallet, 64, 735);
  drawText(ctx, [['VALOR ACUMULADO:', INK]], { x: 286, y: 793, size: 43, maxWidth: 420 });
  drawBox(ctx, 275, 810, 415, 84, 15, '#fff8ea');
  const accumulated = formatBRL(progress.progress).replace(/^R\$\s*/, '');
  drawText(ctx, [['R$ ', ORANGE], [accumulated, INK]], { x: 292, y: 870, size: 56, maxWidth: 380 });
  drawText(ctx, [['/ ', INK], [goal, ORANGE]], { x: 707, y: 872, size: 52, maxWidth: 220 });

  drawProgress(ctx, art, progress);

  drawBox(ctx, 40, 1162, 459, 335, 26, PANEL, true);
  drawBox(ctx, 512, 1162, 473, 335, 26, PANEL, true);
  ctx.drawImage(art.footer, 0, 1449);
  drawRules(ctx, art, rewardLabel);
  drawPayment(ctx, art, pixKey, pixKeyType);

  return canvas.toDataURL('image/png');
}
