import { handleReservationsAdmin, handleReservationsPublic } from './reservations';
import type { Deps as ReservationDeps } from './reservations';

type Env = Cloudflare.Env;
type Row = Record<string, unknown>;
type SaleRow = Row & { items: Row[] };

import { buildLoyaltyProgress, MAX_REDEEM_QUANTITY, splitRedemption, type LoyaltyProgressMap } from '../src/utils/loyalty';
import { formatBRL } from '../src/utils/format';
import type { LoyaltySettings } from '../src/types';

declare global {
  namespace Cloudflare { interface Env { LOGIN_USERNAME?: string; LOGIN_PASSWORD: string; SESSION_SECRET: string; PLATFORM_ADMIN_PASSWORD?: string; CANONICAL_STORE_URL?: string; TURNSTILE_SECRET?: string; TURNSTILE_SITE_KEY?: string } }
}

const MAX_LOYALTY_ADJUSTMENT_CENTS = 1_000_000;
const now = () => new Date().toISOString();
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
const err = (message: string, status = 400) => json({ error: message }, status);
const STORE_TABLES = ['products','price_history','employees','sales','sale_items','payments','stock_movements','period_closures','store_settings','loyalty_settings','loyalty_redemptions','loyalty_adjustments','auth_credentials','reservation_offers','orders','order_items'];
const RESERVATION_TABLES = ['reservation_offers','orders','order_items'];

const CACHE_TTL_MS = 15_000;
const storeLookupCache = new Map<string, { store: ManagedStore; expires: number }>();
const credentialVersionCache = new Map<string, { version: string; expires: number }>();
const schemaReadyStores = new Set<number>();

async function findStore(db: D1Database, slug: string): Promise<ManagedStore | null> {
  const cached = storeLookupCache.get(slug);
  if (cached && cached.expires > Date.now()) return cached.store;
  const store = await first<ManagedStore>(db, 'SELECT id,slug,store_name,username,store_type,created_at FROM managed_stores WHERE slug=?', slug);
  if (store) storeLookupCache.set(slug, { store, expires: Date.now() + CACHE_TTL_MS });
  return store;
}
async function credentialVersion(db: D1Database, slug: string): Promise<string | null> {
  const cached = credentialVersionCache.get(slug);
  if (cached && cached.expires > Date.now()) return cached.version;
  const row = await first<{ version: string }>(db, 'SELECT version FROM auth_credentials WHERE id=1');
  if (row) credentialVersionCache.set(slug, { version: row.version, expires: Date.now() + CACHE_TTL_MS });
  return row?.version ?? null;
}
function storeIndexStatements(db: D1Database, suffix: string) {
  const defs: Array<[string, string, string]> = [
    ['sales_employee', 'sales', 'employee_id'], ['sales_created', 'sales', 'created_at'], ['sales_status_employee', 'sales', 'status,employee_id'],
    ['payments_employee', 'payments', 'employee_id'], ['payments_created', 'payments', 'created_at'],
    ['sale_items_sale', 'sale_items', 'sale_id'], ['sale_items_product', 'sale_items', 'product_id'],
    ['stock_movements_product', 'stock_movements', 'product_id'], ['price_history_product', 'price_history', 'product_id'],
  ];
  return defs.map(([name, table, cols]) => db.prepare(`CREATE INDEX IF NOT EXISTS idx_${name}${suffix} ON ${table}${suffix}(${cols})`));
}
/** Custo opcional em centavos: undefined = não informado, null = sem custo, false = inválido. */
function parseCost(value: unknown): number | null | undefined | false {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const cents = Math.round(Number(value));
  return Number.isFinite(cents) && cents >= 0 && cents <= 100_000_000 ? cents : false;
}
async function ensureCostSchema(rootDb: D1Database, storeId: number) {
  const columns: Array<[string, string, string]> = [
    [`products__${storeId}`, 'cost_cents', 'INTEGER CHECK (cost_cents IS NULL OR cost_cents >= 0)'],
    [`sale_items__${storeId}`, 'unit_cost_cents', 'INTEGER CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0)'],
  ];
  for (const [table, column, definition] of columns) {
    const schema = await first<{sql:string|null}>(rootDb,"SELECT sql FROM sqlite_master WHERE type='table' AND name=?",table);
    if (schema?.sql && !schema.sql.includes(column)) await rootDb.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  }
}
const LOYALTY_SETTINGS_COLUMNS = 'id, enabled, mode, card_title, card_message, card_color, product_id, product_quantity, reward_quantity, purchase_threshold, reward_credits, starts_at, updated_at';

/** Esquema sem CHECK no modo: permite product/general/value sem reconstruir a tabela de novo. */
function loyaltySettingsTableSql(table: string, productsTable: string) {
  return `CREATE TABLE ${table} (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL DEFAULT 'product',
    card_title TEXT NOT NULL DEFAULT 'Cartão fidelidade',
    card_message TEXT NOT NULL DEFAULT 'Junte pontos e ganhe recompensas!',
    card_color TEXT NOT NULL DEFAULT '#047857',
    product_id INTEGER REFERENCES ${productsTable}(id) ON DELETE SET NULL,
    product_quantity INTEGER NOT NULL DEFAULT 5 CHECK (product_quantity > 0),
    reward_quantity INTEGER NOT NULL DEFAULT 1 CHECK (reward_quantity > 0),
    purchase_threshold INTEGER NOT NULL DEFAULT 5 CHECK (purchase_threshold > 0),
    reward_credits INTEGER NOT NULL DEFAULT 5 CHECK (reward_credits > 0),
    threshold_cents INTEGER NOT NULL DEFAULT 7000,
    reward_label TEXT NOT NULL DEFAULT '1 lanche',
    starts_at TEXT,
    updated_at TEXT NOT NULL
  )`;
}

async function ensureLoyaltySchema(rootDb: D1Database, storeId: number) {
  const table = `loyalty_settings__${storeId}`;
  const schema = await first<{sql:string|null}>(rootDb, "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", table);
  if (!schema?.sql) return;
  if (!schema.sql.includes('threshold_cents')) {
    const staging = `loyalty_settings_v2__${storeId}`;
    await run(rootDb, `DROP TABLE IF EXISTS ${staging}`);
    await run(rootDb, loyaltySettingsTableSql(staging, `products__${storeId}`));
    await run(rootDb, `INSERT INTO ${staging} (${LOYALTY_SETTINGS_COLUMNS}) SELECT ${LOYALTY_SETTINGS_COLUMNS} FROM ${table}`);
    await run(rootDb, `DROP TABLE ${table}`);
    await run(rootDb, `ALTER TABLE ${staging} RENAME TO ${table}`);
  }
  if (!await first(rootDb, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", `loyalty_redemptions__${storeId}`)) await cloneStoreTable(rootDb, 'loyalty_redemptions', storeId);
  await run(rootDb, `CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_employee__${storeId} ON loyalty_redemptions__${storeId}(employee_id)`);
  if (!await first(rootDb, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", `loyalty_adjustments__${storeId}`)) await cloneStoreTable(rootDb, 'loyalty_adjustments', storeId);
  await run(rootDb, `CREATE INDEX IF NOT EXISTS idx_loyalty_adjustments_employee__${storeId} ON loyalty_adjustments__${storeId}(employee_id)`);
}

async function cloneStoreTable(db: D1Database, table: string, storeId: number) {
  const schema = await first<{sql:string|null}>(db,"SELECT sql FROM sqlite_master WHERE type='table' AND name=?",table);
  if (!schema?.sql) throw new Error(`Não foi possível preparar a tabela ${table}.`);
  let sql = schema.sql.replace(new RegExp(`^(CREATE TABLE(?: IF NOT EXISTS)?\\s+)\\"?${table}\\"?`, 'i'), (_match, prefix: string) => `${prefix}${table}__${storeId}`);
  for (const ref of STORE_TABLES) sql = sql.replace(new RegExp(`(REFERENCES\\s+)\\"?${ref}\\"?\\b`, 'gi'), (_match, prefix: string) => `${prefix}${ref}__${storeId}`);
  await run(db,sql);
}
function reservationIndexStatements(db: D1Database, suffix: string) {
  const defs: Array<[string, string, string]> = [
    ['orders_status', 'orders', 'status'], ['orders_employee', 'orders', 'employee_id'],
    ['order_items_order', 'order_items', 'order_id'], ['order_items_offer', 'order_items', 'offer_id'], ['offers_status', 'reservation_offers', 'status'],
  ];
  return defs.map(([name, table, cols]) => db.prepare(`CREATE INDEX IF NOT EXISTS idx_${name}${suffix} ON ${table}${suffix}(${cols})`));
}
async function ensureReservationSchema(rootDb: D1Database, storeId: number) {
  for (const table of RESERVATION_TABLES) {
    if (!await first(rootDb,"SELECT name FROM sqlite_master WHERE type='table' AND name=?",`${table}__${storeId}`)) await cloneStoreTable(rootDb, table, storeId);
  }
  const settings = await first<{sql:string|null}>(rootDb,"SELECT sql FROM sqlite_master WHERE type='table' AND name=?",`store_settings__${storeId}`);
  if (settings?.sql && !settings.sql.includes('whatsapp_phone')) await rootDb.prepare(`ALTER TABLE store_settings__${storeId} ADD COLUMN whatsapp_phone TEXT NOT NULL DEFAULT ''`).run();
  await rootDb.batch(reservationIndexStatements(rootDb, `__${storeId}`));
}
async function ensureStoreSchema(rootDb: D1Database, store: ManagedStore) {
  if (store.id === 1 || schemaReadyStores.has(store.id)) return;
  try { await rootDb.prepare("ALTER TABLE managed_stores ADD COLUMN store_type TEXT NOT NULL DEFAULT 'complete' CHECK (store_type IN ('complete','lite'))").run(); } catch {}
  const table = `sales__${store.id}`;
  const schema = await first<{sql:string|null}>(rootDb, "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", table);
  if (schema?.sql && !schema.sql.includes('payment_status')) {
    try { await rootDb.prepare(`ALTER TABLE ${table} ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'untracked' CHECK (payment_status IN ('untracked','paid','pending'))`).run(); } catch {}
    try { await rootDb.prepare(`ALTER TABLE ${table} ADD COLUMN paid_at TEXT`).run(); } catch {}
  }
  await rootDb.batch(storeIndexStatements(rootDb, `__${store.id}`));
  try { await ensureCostSchema(rootDb, store.id); } catch (error) { console.error('Custo de produtos indisponível nesta loja até a migration 0012 ser aplicada.', error); return; }
  try { await ensureReservationSchema(rootDb, store.id); } catch (error) { console.error('Reservas indisponíveis nesta loja até a migration 0011 ser aplicada.', error); return; }
  try { await ensureLoyaltySchema(rootDb, store.id); } catch (error) { console.error('Fidelidade por valor indisponível nesta loja até a migration 0013 ser aplicada.', error); return; }
  schemaReadyStores.add(store.id);
}

const EMPLOYEES_SQL = `SELECT e.id,e.name,e.code,e.department,e.phone,e.email,e.active,e.created_at,COALESCE(s.total,0) total_consumed_cents,COALESCE(p.total,0) total_paid_cents,COALESCE(s.total,0)-COALESCE(p.total,0) balance_cents,MAX(s.last_sale,p.last_pay) last_activity_at FROM employees e LEFT JOIN (SELECT employee_id,SUM(total_cents) total,MAX(created_at) last_sale FROM sales WHERE status='active' GROUP BY employee_id) s ON s.employee_id=e.id LEFT JOIN (SELECT employee_id,SUM(amount_cents) total,MAX(created_at) last_pay FROM payments GROUP BY employee_id) p ON p.employee_id=e.id ORDER BY e.name`;
const DASHBOARD_BALANCES_SQL = `SELECT COALESCE(s.total,0)-COALESCE(p.total,0) balance FROM employees e LEFT JOIN (SELECT employee_id,SUM(total_cents) total FROM sales WHERE status='active' GROUP BY employee_id)s ON s.employee_id=e.id LEFT JOIN (SELECT employee_id,SUM(amount_cents) total FROM payments GROUP BY employee_id)p ON p.employee_id=e.id`;
const DASHBOARD_TOP_SQL = `SELECT si.product_id,si.product_name,COALESCE(p.category,'Outros') category,SUM(si.quantity) units_sold,SUM(si.subtotal_cents) revenue_cents FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id WHERE s.status='active' GROUP BY si.product_id,si.product_name ORDER BY units_sold DESC,revenue_cents DESC LIMIT 6`;
const RECENT_PAYMENTS_SQL = 'SELECT p.*,e.name employee_name FROM payments p JOIN employees e ON e.id=p.employee_id ORDER BY p.created_at DESC,p.id DESC LIMIT 6';
const RECENT_SALES_LIMIT = 200;

async function readDataVersion(rootDb: D1Database, storeId: number): Promise<number | null> {
  try { return Number((await first<{ version: number }>(rootDb, 'SELECT version FROM store_data_version WHERE store_id=?', storeId))?.version ?? 0); } catch { return null; }
}
async function bumpDataVersion(rootDb: D1Database, storeId: number) {
  try { await run(rootDb, 'INSERT INTO store_data_version(store_id,version) VALUES(?,1) ON CONFLICT(store_id) DO UPDATE SET version=version+1', storeId); } catch {}
}

/** Progresso sempre derivado das vendas ativas; resgates apenas descontam as recompensas já conquistadas. */
async function loadLoyaltyProgress(db: D1Database, config: Row, employeeId?: number): Promise<LoyaltyProgressMap> {
  const since = String(config.starts_at ?? '');
  const only = employeeId === undefined ? '' : ' AND employee_id=?';
  const ids = employeeId === undefined ? [] : [employeeId];
  const [sales, redemptions, adjustments] = await db.batch([
    db.prepare(`SELECT employee_id,COALESCE(SUM(total_cents),0) total FROM sales WHERE status='active' AND created_at>=?${only} GROUP BY employee_id`).bind(since, ...ids),
    db.prepare(`SELECT employee_id,COUNT(*) total FROM loyalty_redemptions WHERE 1=1${only} GROUP BY employee_id`).bind(...ids),
    db.prepare(`SELECT employee_id,SUM(amount_cents) total FROM loyalty_adjustments WHERE 1=1${only} GROUP BY employee_id`).bind(...ids),
  ]);
  const byEmployee = (rows: unknown[]) => new Map((rows as Row[]).map((row) => [Number(row.employee_id), Number(row.total)]));
  const salesBy = byEmployee(sales!.results), redeemedBy = byEmployee(redemptions!.results), adjustedBy = byEmployee(adjustments!.results);
  const result: LoyaltyProgressMap = {};
  for (const id of new Set([...salesBy.keys(), ...redeemedBy.keys(), ...adjustedBy.keys()])) {
    result[id] = buildLoyaltyProgress(config as unknown as LoyaltySettings, (salesBy.get(id) ?? 0) + (adjustedBy.get(id) ?? 0), redeemedBy.get(id) ?? 0);
  }
  return result;
}

async function loyaltyProgress(db: D1Database, config: Row, employeeId: number) {
  return (await loadLoyaltyProgress(db, config, employeeId))[employeeId] ?? buildLoyaltyProgress(config as unknown as LoyaltySettings, 0, 0);
}

/** Progresso de todos os clientes para os indicadores; null quando o cartão está desligado ou indisponível. */
async function loyaltyOverview(db: D1Database, config: Row | undefined): Promise<LoyaltyProgressMap | null> {
  if (!config?.enabled) return null;
  try { return await loadLoyaltyProgress(db, config); } catch (error) { console.error('Indicadores de fidelidade indisponíveis.', error); return null; }
}

/** Tudo que o app precisa para abrir, em uma chamada e uma ida ao D1. Responde só `unchanged` se a versão bater. */
async function bootstrap(rootDb: D1Database, db: D1Database, storeId: number, since: string | null) {
  const version = await readDataVersion(rootDb, storeId);
  if (version !== null && since !== null && Number(since) === version) return { unchanged: true, version };
  const [rev, paid, balances, low, top, payments, products, employees, sales, items, settings, loyalty, pendingOrders] = await db.batch([
    db.prepare("SELECT COALESCE(SUM(total_cents),0) total FROM sales WHERE status='active'"),
    db.prepare('SELECT COALESCE(SUM(amount_cents),0) total FROM payments'),
    db.prepare(DASHBOARD_BALANCES_SQL),
    db.prepare('SELECT * FROM products WHERE stock<=min_stock ORDER BY stock,name'),
    db.prepare(DASHBOARD_TOP_SQL),
    db.prepare(RECENT_PAYMENTS_SQL),
    db.prepare('SELECT * FROM products ORDER BY category,name'),
    db.prepare(EMPLOYEES_SQL),
    db.prepare(`${saleSelect} ORDER BY s.created_at DESC,s.id DESC LIMIT ${RECENT_SALES_LIMIT}`),
    db.prepare(`SELECT * FROM sale_items WHERE sale_id IN (SELECT id FROM sales ORDER BY created_at DESC,id DESC LIMIT ${RECENT_SALES_LIMIT}) ORDER BY id`),
    db.prepare('SELECT * FROM store_settings WHERE id=1'),
    db.prepare('SELECT * FROM loyalty_settings WHERE id=1'),
    db.prepare("SELECT COUNT(*) n FROM orders WHERE status='pending_review'"),
  ]);
  const itemsBySale = new Map<number, Row[]>();
  for (const item of items!.results as Row[]) itemsBySale.set(Number(item.sale_id), [...(itemsBySale.get(Number(item.sale_id)) ?? []), item]);
  const saleList = (sales!.results as Row[]).map((sale) => ({ ...sale, items: itemsBySale.get(Number(sale.id)) ?? [] }));
  const balanceRows = balances!.results as Array<{ balance: number }>;
  const revenue = Number((rev!.results[0] as { total: number } | undefined)?.total ?? 0);
  return {
    version,
    products: products!.results,
    employees: employees!.results,
    sales: saleList,
    settings: settings!.results[0] ?? null,
    loyalty: loyalty!.results[0] ?? null,
    loyaltyProgress: await loyaltyOverview(db, loyalty!.results[0] as Row | undefined),
    summary: {
      total_revenue_cents: revenue, total_credit_sales_cents: revenue,
      total_received_cents: Number((paid!.results[0] as { total: number } | undefined)?.total ?? 0),
      total_pending_cents: balanceRows.reduce((sum, r) => sum + Math.max(0, Number(r.balance)), 0),
      debtors_count: balanceRows.filter((r) => Number(r.balance) > 0).length,
      low_stock_products: low!.results, top_products: top!.results,
      recent_sales: saleList.slice(0, 6), recent_payments: payments!.results,
      pending_orders: Number((pendingOrders!.results[0] as { n: number } | undefined)?.n ?? 0),
    },
  };
}

function scopedDatabase(db: D1Database, storeId: number): D1Database {
  if (storeId === 1) return db;
  const names = STORE_TABLES.join('|');
  const rewrite = (sql: string) => sql.replace(new RegExp(`\\b(FROM|JOIN|INTO|UPDATE|DELETE\\s+FROM)\\s+(${names})\\b`, 'gi'), (_match, operation: string, table: string) => `${operation} ${table}__${storeId}`);
  return {
    prepare: (sql: string) => db.prepare(rewrite(sql)),
    batch: (statements: D1PreparedStatement[]) => db.batch(statements),
  } as D1Database;
}

function sessionCookieName(storeSlug: string) {
  return storeSlug === 'marlene' ? 'marlene_session' : `store_${storeSlug.replaceAll('-', '_')}_session`;
}
function sessionCookiePath(storeSlug: string) {
  return storeSlug === 'marlene' ? '/' : `/s/${storeSlug}`;
}

async function all<T = Row>(db: D1Database, sql: string, ...values: unknown[]) {
  return (await db.prepare(sql).bind(...values).all<T>()).results;
}
async function first<T = Row>(db: D1Database, sql: string, ...values: unknown[]) {
  return db.prepare(sql).bind(...values).first<T>();
}
async function run(db: D1Database, sql: string, ...values: unknown[]) {
  return db.prepare(sql).bind(...values).run();
}
async function batch(db: D1Database, statements: D1PreparedStatement[]) {
  return db.batch(statements);
}
async function body(req: Request) {
  try { return await req.json<Record<string, any>>(); } catch { return {}; }
}
async function saleRows(db: D1Database, rows: Row[]): Promise<SaleRow[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const items = await all<Row>(db, `SELECT * FROM sale_items WHERE sale_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ...ids);
  const grouped = new Map<number, Row[]>();
  for (const item of items) grouped.set(Number(item.sale_id), [...(grouped.get(Number(item.sale_id)) ?? []), item]);
  return rows.map((r) => ({ ...r, items: grouped.get(Number(r.id)) ?? [] }));
}
async function balance(db: D1Database, id: number) {
  const row = await first<{ consumed: number; paid: number }>(db, `SELECT
    (SELECT COALESCE(SUM(total_cents),0) FROM sales WHERE employee_id=? AND status='active') consumed,
    (SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE employee_id=?) paid`, id, id);
  return Number(row?.consumed ?? 0) - Number(row?.paid ?? 0);
}
async function newId(db: D1Database, table: string) {
  const row = await first<{ id: number }>(db, `SELECT COALESCE(MAX(id),0) id FROM ${table}`);
  const timeId = Date.now() * 1000 + crypto.getRandomValues(new Uint16Array(1))[0]! % 1000;
  return Math.max(timeId, Number(row?.id ?? 0) + 1);
}
const saleSelect = `SELECT s.*, e.name employee_name, e.department employee_department FROM sales s JOIN employees e ON e.id=s.employee_id`;

function base64Url(bytes: Uint8Array) {
  let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
function fromBase64Url(value: string) {
  const base=value.replaceAll('-','+').replaceAll('_','/');
  const binary=atob(base+'='.repeat((4-base.length%4)%4));
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
async function signSession(expiration: string, secret: string) {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const signature=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(expiration)));
  return `${expiration}.${base64Url(signature)}`;
}
async function isAuthenticated(req: Request, env: Env, storeSlug: string) {
  const cookieName = sessionCookieName(storeSlug);
  const cookie=req.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if(!cookie||!env.SESSION_SECRET)return false;
  const [expiration,version,signature]=cookie.split('.');
  if(!expiration||!version||!signature||Number(expiration)<Date.now())return false;
  if(await credentialVersion(env.DB,storeSlug)!==version)return false;
  const signed=await signSession(`${expiration}.${version}`,env.SESSION_SECRET);
  const expectedBytes=fromBase64Url(signed.split('.')[1]!),actualBytes=fromBase64Url(signature);
  if(expectedBytes.length!==actualBytes.length)return false;
  let difference=0;for(let i=0;i<expectedBytes.length;i++)difference|=expectedBytes[i]!^actualBytes[i]!;
  return difference===0;
}
async function hashPassword(password: string, salt: string, secret: string) {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`${salt}:${password}`));
  return base64Url(new Uint8Array(bytes));
}
async function saveCredential(db: D1Database, password: string, secret: string, table = 'auth_credentials') {
  const salt=base64Url(crypto.getRandomValues(new Uint8Array(24))),version=crypto.randomUUID(),updated=now();
  const passwordHash=await hashPassword(password,salt,secret);
  await run(db,`INSERT INTO ${table}(id,password_salt,password_hash,version,updated_at) VALUES(1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET password_salt=excluded.password_salt,password_hash=excluded.password_hash,version=excluded.version,updated_at=excluded.updated_at`,salt,passwordHash,version,updated);
  return version;
}
async function verifyPassword(password: string, env: Env, table = 'auth_credentials', fallbackPassword = env.LOGIN_PASSWORD) {
  const credential=await first<{password_salt:string;password_hash:string}>(env.DB,`SELECT password_salt,password_hash FROM ${table} WHERE id=1`);
  if(credential){
    const actual=await hashPassword(password,credential.password_salt,env.SESSION_SECRET);
    return actual.length===credential.password_hash.length && [...actual].reduce((n,c,i)=>n|(c.charCodeAt(0)^credential.password_hash.charCodeAt(i)),0)===0;
  }
  if(!fallbackPassword)return false;
  const encoder=new TextEncoder(),a=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(password))),b=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(fallbackPassword)));
  if(a.length!==b.length)return false;let difference=0;for(let i=0;i<a.length;i++)difference|=a[i]!^b[i]!;return difference===0;
}
async function sessionCookie(version: string, env: Env, storeSlug: string) {
  const expiration=String(Date.now()+8*60*60*1000),signed=await signSession(`${expiration}.${version}`,env.SESSION_SECRET);
  return `${sessionCookieName(storeSlug)}=${expiration}.${version}.${signed.split('.')[1]}; Path=${sessionCookiePath(storeSlug)}; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`;
}
async function login(req: Request, env: Env, expectedUsername: string, storeSlug: string, credentialTable = 'auth_credentials', fallbackPassword = env.LOGIN_PASSWORD) {
  if(!env.SESSION_SECRET)return err('Autenticação ainda não foi configurada.',503);
  if(!await first(env.DB,`SELECT id FROM ${credentialTable} WHERE id=1`)&&!fallbackPassword)return err('Configure uma senha inicial para a loja.',503);
  const data=await body(req),username=String(data.username??'').trim().toLowerCase(),candidate=String(data.password??'');
  if(!expectedUsername || username!==expectedUsername)return err('Login ou senha incorretos.',401);
  if(!await verifyPassword(candidate,env,credentialTable,fallbackPassword))return err('Login ou senha incorretos.',401);
  const existing=await first<{version:string}>(env.DB,`SELECT version FROM ${credentialTable} WHERE id=1`);
  const version=existing?.version??await saveCredential(env.DB,candidate,env.SESSION_SECRET,credentialTable);
  return new Response(JSON.stringify({authenticated:true}),{headers:{'Content-Type':'application/json','Set-Cookie':await sessionCookie(version,env,storeSlug)}});
}
async function changePassword(req: Request, env: Env, storeSlug: string) {
  const data=await body(req),current=String(data.current_password??''),next=String(data.new_password??''),confirmation=String(data.confirm_password??'');
  if(!await verifyPassword(current,env))return err('Senha atual incorreta.',401);
  if(next.length<12)return err('A nova senha deve ter pelo menos 12 caracteres.');
  if(next!==confirmation)return err('A confirmação da nova senha não confere.');
  const version=await saveCredential(env.DB,next,env.SESSION_SECRET);
  credentialVersionCache.delete(storeSlug);
  return new Response(JSON.stringify({updated:true}),{headers:{'Content-Type':'application/json','Set-Cookie':await sessionCookie(version,env,storeSlug)}});
}

async function createSale(db: D1Database, input: { employee_id: number; items: Array<{ product_id: number; quantity: number }>; notes?: string; created_by?: string; payment_status?: 'paid' | 'pending'; corrected_from_sale_id?: number | null; stockCredits?: Map<number, number>; preStatements?: D1PreparedStatement[]; saleId?: number; chargeCents?: number }) {
  const employee = await first<{ id: number; name: string; active: number }>(db, 'SELECT id,name,active FROM employees WHERE id=?', input.employee_id);
  if (!employee) throw new Error('Cliente não encontrado.');
  if (!employee.active) throw new Error('Cliente está inativo.');
  if (!Array.isArray(input.items) || !input.items.length) throw new Error('Adicione pelo menos um produto à venda.');
  const merged = new Map<number, number>();
  for (const item of input.items) {
    const pid = Number(item.product_id), qty = Math.round(Number(item.quantity));
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantidade de produto inválida.');
    merged.set(pid, (merged.get(pid) ?? 0) + qty);
  }
  const lines: Array<{ id: number; product: Row; qty: number; subtotal: number; before: number }> = [];
  for (const [pid, qty] of merged) {
    const product = await first<Row>(db, 'SELECT id,name,price_cents,cost_cents,stock,available FROM products WHERE id=?', pid);
    if (!product) throw new Error(`Produto #${pid} não encontrado.`);
    if (!product.available) throw new Error(`O produto "${product.name}" está indisponível para venda.`);
    const before = Number(product.stock) + (input.stockCredits?.get(pid) ?? 0);
    if (before < qty) throw new Error(`Estoque insuficiente para "${product.name}" (disponível: ${before}).`);
    lines.push({ id: pid, product, qty, subtotal: Number(product.price_cents) * qty, before });
  }
  // Cobrança parcial (diferença do brinde): o estoque sai inteiro, mas só o valor informado é cobrado.
  if (input.chargeCents !== undefined) {
    if (lines.length !== 1) throw new Error('Cobrança parcial vale para um único produto.');
    const line = lines[0]!;
    line.subtotal = input.chargeCents;
    line.product = { ...line.product, price_cents: Math.round(input.chargeCents / line.qty) };
  }
  const saleId = input.saleId ?? await newId(db, 'sales'), stamp = now(), actor = input.created_by || 'Administrador';
  const total = lines.reduce((sum, line) => sum + line.subtotal, 0);
  const statements: D1PreparedStatement[] = [...(input.preStatements ?? []), db.prepare(`INSERT INTO sales(id,employee_id,total_cents,status,notes,corrected_from_sale_id,created_by,created_at,payment_status,paid_at)
    VALUES(?,?,?,'active',?,?,?,?,?,?)`).bind(saleId, input.employee_id, total, input.notes?.trim() ?? '', input.corrected_from_sale_id ?? null, actor, stamp, input.payment_status ?? 'untracked', input.payment_status === 'paid' ? stamp : null)];
  for (const line of lines) {
    const after = line.before - line.qty;
    statements.push(db.prepare(`INSERT INTO sale_items(sale_id,product_id,product_name,quantity,unit_price_cents,subtotal_cents,unit_cost_cents) VALUES(?,?,?,?,?,?,?)`)
      .bind(saleId, line.id, line.product.name, line.qty, line.product.price_cents, line.subtotal, line.product.cost_cents ?? null));
    statements.push(db.prepare(`UPDATE products SET stock=?,updated_at=? WHERE id=? AND stock>=?`).bind(after, stamp, line.id, line.qty));
    statements.push(db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,reference_id,created_by,created_at)
      VALUES(?,'sale',?,?,?,?,?,?,?)`).bind(line.id, -line.qty, line.before, after, `Venda #${saleId} (${employee.name})`, saleId, actor, stamp));
  }
  await batch(db, statements);
  const row = await first<Row>(db, `${saleSelect} WHERE s.id=?`, saleId);
  return (await saleRows(db, row ? [row] : []))[0];
}

/**
 * Edição de uma venda no próprio lançamento (loja Lite): troca itens, quantidades, preços, cliente e situação do pagamento.
 * Mantém número e data da venda; o estoque recebe só a diferença e cada ajuste fica registrado em `stock_movements`.
 */
async function editSale(db: D1Database, saleId: number, input: { items?: unknown; employee_id?: unknown; payment_status?: unknown; actor?: string }) {
  const sale = await first<Row>(db, 'SELECT * FROM sales WHERE id=?', saleId);
  if (!sale) throw new Error('Venda não encontrada.');
  if (sale.status !== 'active') throw new Error('Esta venda foi cancelada e não pode mais ser alterada.');
  if (!Array.isArray(input.items) || !input.items.length) throw new Error('A venda precisa ter pelo menos um produto. Para apagar tudo, cancele a venda.');
  const employeeId = Number(input.employee_id ?? sale.employee_id);
  const employee = await first<{ id: number; name: string; active: number }>(db, 'SELECT id,name,active FROM employees WHERE id=?', employeeId);
  if (!employee) throw new Error('Cliente não encontrado.');
  if (employeeId !== Number(sale.employee_id) && !employee.active) throw new Error('Cliente está inativo.');
  const paymentStatus = input.payment_status === 'pending' ? 'pending' : input.payment_status === 'paid' ? 'paid' : String(sale.payment_status);

  const oldItems = await all<Row>(db, 'SELECT * FROM sale_items WHERE sale_id=?', saleId);
  const oldByProduct = new Map(oldItems.map((item) => [Number(item.product_id), item]));
  const wanted = new Map<number, { qty: number; price: number | null }>();
  for (const raw of input.items as Array<Record<string, unknown>>) {
    const productId = Number(raw.product_id), qty = Math.round(Number(raw.quantity));
    if (!Number.isInteger(productId) || !Number.isFinite(qty) || qty <= 0) throw new Error('Quantidade de produto inválida.');
    const price = raw.unit_price_cents === undefined || raw.unit_price_cents === null ? null : Math.round(Number(raw.unit_price_cents));
    if (price !== null && (!Number.isFinite(price) || price < 0 || price > 100_000_000)) throw new Error('Preço inválido.');
    const current = wanted.get(productId);
    wanted.set(productId, { qty: (current?.qty ?? 0) + qty, price: current?.price ?? price });
  }

  const stamp = now(), actor = input.actor || 'Administrador', statements: D1PreparedStatement[] = [];
  statements.push(db.prepare('DELETE FROM sale_items WHERE sale_id=?').bind(saleId));
  let total = 0;
  for (const productId of new Set([...oldByProduct.keys(), ...wanted.keys()])) {
    const old = oldByProduct.get(productId), want = wanted.get(productId);
    const product = await first<Row>(db, 'SELECT id,name,price_cents,cost_cents,stock,available FROM products WHERE id=?', productId);
    const delta = (want?.qty ?? 0) - Number(old?.quantity ?? 0);
    if (want) {
      if (!product) throw new Error(`Produto #${productId} não encontrado.`);
      if (!old && !product.available) throw new Error(`O produto "${product.name}" está indisponível para venda.`);
      const price = want.price ?? Number(old?.unit_price_cents ?? product.price_cents);
      // Item intocado mantém o subtotal gravado (a cobrança parcial do brinde pode não ser múltiplo da quantidade).
      const untouched = old && want.qty === Number(old.quantity) && price === Number(old.unit_price_cents);
      const subtotal = untouched ? Number(old.subtotal_cents) : price * want.qty;
      total += subtotal;
      statements.push(db.prepare('INSERT INTO sale_items(sale_id,product_id,product_name,quantity,unit_price_cents,subtotal_cents,unit_cost_cents) VALUES(?,?,?,?,?,?,?)')
        .bind(saleId, productId, old?.product_name ?? product.name, want.qty, price, subtotal, old ? old.unit_cost_cents ?? null : product.cost_cents ?? null));
    }
    if (delta !== 0 && product) {
      const before = Number(product.stock), after = before - delta;
      if (after < 0) throw new Error(`Estoque insuficiente para "${product.name}" (disponível: ${before}).`);
      statements.push(db.prepare('UPDATE products SET stock=?,updated_at=? WHERE id=?').bind(after, stamp, productId),
        db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,reference_id,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
          .bind(productId, delta > 0 ? 'sale' : 'sale_reversal', -delta, before, after, `Edição da Venda #${saleId} (${employee.name})`, saleId, actor, stamp));
    }
  }
  const paidAt = paymentStatus === 'paid' ? (sale.payment_status === 'paid' && sale.paid_at ? sale.paid_at : stamp) : null;
  statements.push(db.prepare('UPDATE sales SET employee_id=?,total_cents=?,payment_status=?,paid_at=? WHERE id=?').bind(employeeId, total, paymentStatus, paidAt, saleId));
  await batch(db, statements);
  const row = await first<Row>(db, `${saleSelect} WHERE s.id=?`, saleId);
  return (await saleRows(db, row ? [row] : []))[0];
}

type ManagedStore = { id: number; slug: string; store_name: string; username: string; store_type: 'complete' | 'lite'; created_at: string };

async function createManagedStore(db: D1Database, env: Env, data: Record<string, any>) {
  const storeName = String(data.store_name ?? '').trim().slice(0, 80);
  const slug = String(data.slug ?? '').trim().toLowerCase();
  const username = String(data.username ?? '').trim().toLowerCase();
  const password = String(data.password ?? '');
  const storeType = data.store_type === 'lite' ? 'lite' : 'complete';
  if (!storeName) throw new Error('Informe o nome da loja.');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug === 'marlene' || slug === 'admin') throw new Error('Escolha um caminho válido e ainda não utilizado para a loja.');
  if (!username) throw new Error('Informe o login do responsável.');
  if (password.length < 12) throw new Error('A senha inicial deve ter pelo menos 12 caracteres.');
  const stamp = now();
  const created = await db.prepare('INSERT INTO managed_stores(slug,store_name,username,created_at,store_type) VALUES(?,?,?,?,?)').bind(slug,storeName,username,stamp,storeType).run();
  const storeId = Number(created.meta.last_row_id) || Number((await first<{id:number}>(db,'SELECT id FROM managed_stores WHERE slug=?',slug))?.id);
  const tableNames = [...STORE_TABLES];
  try {
    for (const table of tableNames) await cloneStoreTable(db, table, storeId);
    await db.batch([...storeIndexStatements(db, `__${storeId}`), ...reservationIndexStatements(db, `__${storeId}`)]);
    schemaReadyStores.add(storeId);
    const scoped = scopedDatabase(db,storeId);
    await run(scoped,`INSERT INTO store_settings(id,store_name,logo_data_url,pix_key,pix_key_type,pix_beneficiary_name,pix_city,billing_message_template,brand_primary_color,brand_secondary_color,updated_at)
      VALUES(1,?,'','','auto',?,'SAO PAULO','', '#047857','#f59e0b',?)`,storeName,storeName.toUpperCase().slice(0,25),stamp);
    await run(scoped,"INSERT INTO loyalty_settings(id,updated_at) VALUES(1,?)",stamp);
    for (const product of (Array.isArray(data.products) ? data.products : [])) {
      const name = String(product.name ?? '').trim();
      if (!name) continue;
      const id = await newId(scoped,'products'), price = Math.max(0,Math.round(Number(product.price_cents ?? 0))), stock = Math.max(0,Math.round(Number(product.stock ?? 0)));
      await run(scoped,'INSERT INTO products(id,name,description,category,image_url,price_cents,stock,min_stock,available,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,name,String(product.description??''),String(product.category??'Lanches & Bebidas'),String(product.image_url??''),price,stock,Math.max(0,Math.round(Number(product.min_stock??5))),product.available?1:0,stamp,stamp);
    }
    await saveCredential(scoped,password,env.SESSION_SECRET);
    return { id:storeId,slug,store_name:storeName,username,store_type:storeType,created_at:stamp } satisfies ManagedStore;
  } catch (error) {
    await run(db,'DELETE FROM managed_stores WHERE id=?',storeId);
    throw error;
  }
}

async function updateManagedStore(db: D1Database, env: Env, storeId: number, data: Record<string, any>) {
  const store = await first<ManagedStore>(db, 'SELECT id,slug,store_name,username,store_type,created_at FROM managed_stores WHERE id=?', storeId);
  if (!store) return err('Loja não encontrada.', 404);
  const storeName = String(data.store_name ?? store.store_name).trim().slice(0, 80);
  const username = String(data.username ?? store.username).trim().toLowerCase();
  const newPassword = String(data.new_password ?? '');
  if (!storeName) return err('Informe o nome da loja.');
  if (!username) return err('Informe o login do responsável.');
  if (newPassword && newPassword.length < 12) return err('A nova senha deve ter pelo menos 12 caracteres.');
  await run(db, 'UPDATE managed_stores SET store_name=?,username=? WHERE id=?', storeName, username, storeId);
  const scoped = scopedDatabase(db, storeId);
  if (storeName !== store.store_name) await run(scoped, 'UPDATE store_settings SET store_name=?,updated_at=? WHERE id=1', storeName, now());
  // Trocar a senha gera nova versão de credencial e derruba as sessões abertas da loja.
  if (newPassword) await saveCredential(scoped, newPassword, env.SESSION_SECRET);
  storeLookupCache.delete(store.slug);
  credentialVersionCache.delete(store.slug);
  console.log(JSON.stringify({ event: 'admin.store_updated', storeId, slug: store.slug, usernameChanged: username !== store.username, passwordChanged: Boolean(newPassword) }));
  return json({ ...store, store_name: storeName, username } satisfies ManagedStore);
}

async function isPlatformAuthenticated(req: Request, env: Env, db: D1Database) {
  const cookie=req.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith('platform_session='))?.slice('platform_session='.length);
  if(!cookie||!env.SESSION_SECRET)return false;
  const [expiration,version,signature]=cookie.split('.');
  if(!expiration||!version||!signature||Number(expiration)<Date.now())return false;
  const credential=await first<{version:string}>(db,'SELECT version FROM platform_admin_credentials WHERE id=1');
  if(!credential||credential.version!==version)return false;
  const signed=await signSession(`${expiration}.${version}`,env.SESSION_SECRET);
  const expectedBytes=fromBase64Url(signed.split('.')[1]!),actualBytes=fromBase64Url(signature);
  if(expectedBytes.length!==actualBytes.length)return false;
  let difference=0;for(let i=0;i<expectedBytes.length;i++)difference|=expectedBytes[i]!^actualBytes[i]!;
  return difference===0;
}

async function handlePlatformApi(req: Request, env: Env): Promise<Response> {
  const db=env.DB,path=new URL(req.url).pathname,method=req.method;
  if(path==='/api/admin/auth/status'&&method==='GET')return json({authenticated:await isPlatformAuthenticated(req,env,db)});
  if(path==='/api/admin/auth/login'&&method==='POST'){
    if(!env.PLATFORM_ADMIN_PASSWORD)return err('A senha do administrador ainda não foi configurada.',503);
    const data=await body(req);
    if(String(data.username??'').trim().toLowerCase()!=='admin')return err('Login ou senha incorretos.',401);
    if(!await verifyPassword(String(data.password??''),{...env,DB:db} as Env,'platform_admin_credentials',env.PLATFORM_ADMIN_PASSWORD))return err('Login ou senha incorretos.',401);
    const existing=await first<{version:string}>(db,'SELECT version FROM platform_admin_credentials WHERE id=1');
    const version=existing?.version??await saveCredential(db,String(data.password),env.SESSION_SECRET,'platform_admin_credentials');
    const expiration=String(Date.now()+8*60*60*1000),signed=await signSession(`${expiration}.${version}`,env.SESSION_SECRET);
    return new Response(JSON.stringify({authenticated:true}),{headers:{'Content-Type':'application/json','Set-Cookie':`platform_session=${expiration}.${version}.${signed.split('.')[1]}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`}});
  }
  if(path==='/api/admin/auth/logout'&&method==='POST')return new Response(JSON.stringify({authenticated:false}),{headers:{'Content-Type':'application/json','Set-Cookie':'platform_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'}});
  if(!await isPlatformAuthenticated(req,env,db))return err('Faça login como administrador da plataforma.',401);
  if(path==='/api/admin/stores'&&method==='GET')return json(await all<ManagedStore>(db,'SELECT id,slug,store_name,username,store_type,created_at FROM managed_stores ORDER BY id'));
  if(path==='/api/admin/stores'&&method==='POST')return json(await createManagedStore(db,env,await body(req)),201);
  const storeMatch=path.match(/^\/api\/admin\/stores\/(\d+)$/);
  if(storeMatch&&method==='PATCH')return updateManagedStore(db,env,Number(storeMatch[1]),await body(req));
  return err('Rota administrativa não encontrada.',404);
}

const IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

async function findIdempotentReplay(rootDb: D1Database, storeId: number, key: string): Promise<Response | null> {
  try {
    const row = await first<{ status: number; body: string }>(rootDb, 'SELECT status,body FROM idempotency_keys WHERE store_id=? AND key=?', storeId, key);
    return row ? new Response(row.body, { status: row.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'X-Idempotent-Replay': 'true' } }) : null;
  } catch { return null; }
}
async function saveIdempotentResult(rootDb: D1Database, storeId: number, key: string, response: Response) {
  try {
    await run(rootDb, 'INSERT OR IGNORE INTO idempotency_keys(store_id,key,status,body,created_at) VALUES(?,?,?,?,?)', storeId, key, response.status, await response.clone().text(), Date.now());
    if (Math.random() < 0.02) await run(rootDb, 'DELETE FROM idempotency_keys WHERE created_at<?', Date.now() - IDEMPOTENCY_TTL_MS);
  } catch {}
}

const reservationDeps: ReservationDeps = { json, err, first, all, run, body, newId, now, balance, createSale: (db, input) => createSale(db, input as Parameters<typeof createSale>[1]) };

async function handleApi(req: Request, env: Env, store: ManagedStore, rootDb: D1Database): Promise<Response> {
  const rawKey = req.method === 'POST' ? req.headers.get('Idempotency-Key') : null;
  const idempotencyKey = rawKey && IDEMPOTENCY_KEY_PATTERN.test(rawKey) ? rawKey : null;
  // A reexecução só é consultada depois da autenticação (dentro de routeApi), para não vazar respostas.
  const response = await routeApi(req, env, store, rootDb, idempotencyKey);
  const isMutation = req.method !== 'GET' && response.ok && !/^\/api\/(auth|public\/(identify|logout))/.test(new URL(req.url).pathname);
  if (isMutation && response.headers.get('X-Idempotent-Replay') !== 'true') {
    await bumpDataVersion(rootDb, store.id);
    if (idempotencyKey) await saveIdempotentResult(rootDb, store.id, idempotencyKey, response);
  }
  return response;
}

async function routeApi(req: Request, env: Env, store: ManagedStore, rootDb: D1Database, idempotencyKey: string | null = null): Promise<Response> {
  await ensureStoreSchema(rootDb, store);
  const storeEnv = { ...env, DB: scopedDatabase(rootDb,store.id) } as Env;
  const db = storeEnv.DB, url = new URL(req.url), path = url.pathname, method = req.method;
  const match = path.match(/^\/api\/(products|employees|sales)\/(\d+)(?:\/(stock|statement|cancel|correct|settle|edit))?$/);
  try {
    if (path === '/api/store-info' && method === 'GET') return json(store);
    if (path === '/api/auth/status' && method === 'GET') return json({ authenticated: await isAuthenticated(req, storeEnv, store.slug) });
    if (path === '/api/auth/login' && method === 'POST') return login(req, storeEnv,store.username,store.slug);
    if (path === '/api/auth/logout' && method === 'POST') return new Response(JSON.stringify({ authenticated: false }), { headers: { 'Content-Type': 'application/json', 'Set-Cookie': `${sessionCookieName(store.slug)}=; Path=${sessionCookiePath(store.slug)}; HttpOnly; Secure; SameSite=Strict; Max-Age=0` } });
    if (path.startsWith('/api/public/')) return handleReservationsPublic({ req, url, path, method, db, rootDb, deps: reservationDeps, store, env: storeEnv, cookieName: `cust_${store.slug.replaceAll('-', '_')}`, cookiePath: sessionCookiePath(store.slug) });
    if (!await isAuthenticated(req, storeEnv, store.slug)) return err('Faça login para acessar os dados da loja.', 401);
    if (idempotencyKey) { const replay = await findIdempotentReplay(rootDb, store.id, idempotencyKey); if (replay) return replay; }
    if (store.store_type !== 'lite') { const handled = await handleReservationsAdmin({ req, url, path, method, db, deps: reservationDeps }); if (handled) return handled; }
    if (path === '/api/auth/password' && method === 'POST') return changePassword(req, storeEnv,store.slug);
    if (path === '/api/bootstrap' && method === 'GET') return json(await bootstrap(rootDb, db, store.id, url.searchParams.get('since')));
    if (path === '/api/settings' && method === 'GET') return json(await first(db, 'SELECT * FROM store_settings WHERE id=1'));
    if (path === '/api/settings' && method === 'PUT') {
      const data = await body(req), old = await first<Row>(db, 'SELECT * FROM store_settings WHERE id=1') ?? {};
      const types = ['auto','telefone','cpf_cnpj','email','aleatoria'];
      const logo = String(data.logo_data_url ?? old.logo_data_url ?? '').trim();
      if (logo && !logo.startsWith('data:image/') && !logo.startsWith('/')) return err('Formato de logotipo inválido.');
      const primaryColor = /^#[0-9a-fA-F]{6}$/.test(String(data.brand_primary_color ?? old.brand_primary_color ?? '')) ? String(data.brand_primary_color ?? old.brand_primary_color) : '#047857';
      const whatsappPhone = String(data.whatsapp_phone ?? old.whatsapp_phone ?? '').replace(/\D/g, '').slice(0, 15);
      const secondaryColor = /^#[0-9a-fA-F]{6}$/.test(String(data.brand_secondary_color ?? old.brand_secondary_color ?? '')) ? String(data.brand_secondary_color ?? old.brand_secondary_color) : '#f59e0b';
      await run(db, `UPDATE store_settings SET store_name=?,logo_data_url=?,pix_key=?,pix_key_type=?,pix_beneficiary_name=?,pix_city=?,billing_message_template=?,brand_primary_color=?,brand_secondary_color=?,whatsapp_phone=?,updated_at=? WHERE id=1`,
        String(data.store_name ?? old.store_name ?? 'Marlene Interprise').trim() || 'Marlene Interprise', logo,
        String(data.pix_key ?? old.pix_key ?? '').trim(), types.includes(data.pix_key_type) ? data.pix_key_type : (old.pix_key_type ?? 'auto'),
        String(data.pix_beneficiary_name ?? old.pix_beneficiary_name ?? 'MARLENE INTERPRISE').trim(),
        String(data.pix_city ?? old.pix_city ?? 'SAO PAULO').trim(), String(data.billing_message_template ?? old.billing_message_template ?? ''), primaryColor, secondaryColor, whatsappPhone, now());
      return json(await first(db, 'SELECT * FROM store_settings WHERE id=1'));
    }
    if (path === '/api/loyalty/settings' && method === 'GET') return json(await first(db, 'SELECT * FROM loyalty_settings WHERE id=1'));
    if (path === '/api/loyalty/settings' && method === 'PUT') {
      const d = await body(req), enabled = d.enabled ? 1 : 0;
      const previous = await first<{enabled:number;starts_at:string|null}>(db, 'SELECT enabled,starts_at FROM loyalty_settings WHERE id=1');
      const stamp = now();
      const thresholdCents = Math.max(100, Math.min(10000000, Math.round(Number(d.threshold_cents) || 7000)));
      const rewardLabel = String(d.reward_label ?? '').trim().slice(0, 40) || '1 lanche';
      const cardColor = /^#[0-9a-fA-F]{6}$/.test(String(d.card_color ?? '')) ? String(d.card_color) : '#047857';
      const cardTitle = String(d.card_title ?? '').trim().slice(0, 48) || 'Cartão fidelidade';
      const cardMessage = String(d.card_message ?? '').trim().slice(0, 120) || 'Junte pontos e ganhe recompensas!';
      const startsAt = enabled && (!previous?.enabled || !previous.starts_at) ? stamp : previous?.starts_at ?? null;
      await run(db, "UPDATE loyalty_settings SET enabled=?,mode='value',card_title=?,card_message=?,card_color=?,threshold_cents=?,reward_label=?,starts_at=?,updated_at=? WHERE id=1", enabled, cardTitle, cardMessage, cardColor, thresholdCents, rewardLabel, startsAt, stamp);
      return json(await first(db, 'SELECT * FROM loyalty_settings WHERE id=1'));
    }
    const loyaltyCardMatch = path.match(/^\/api\/loyalty\/cards\/(\d+)$/);
    if (loyaltyCardMatch && method === 'GET') {
      const employeeId = Number(loyaltyCardMatch[1]), config = await first<Row>(db, 'SELECT * FROM loyalty_settings WHERE id=1');
      if (!config) return err('Configuração de fidelidade não encontrada.', 404);
      if (!await first(db, 'SELECT id FROM employees WHERE id=?', employeeId)) return err('Cliente não encontrado.', 404);
      return json(await loyaltyProgress(db, config, employeeId));
    }
    if (path === '/api/loyalty/adjust' && method === 'POST') {
      const d = await body(req);
      const config = await first<Row>(db, 'SELECT * FROM loyalty_settings WHERE id=1');
      if (!config?.enabled) return err('O cartão fidelidade não está ativo.', 409);
      const employeeId = Number(d.employee_id), amount = Number(d.amount_cents);
      if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_LOYALTY_ADJUSTMENT_CENTS) return err('Informe um valor de crédito válido (até R$ 10.000,00).');
      if (!await first(db, 'SELECT id FROM employees WHERE id=?', employeeId)) return err('Cliente não encontrado.', 404);
      const current = await loyaltyProgress(db, config, employeeId);
      if (current.total_cents + amount < 0) return err('Não é possível retirar mais do que o cliente tem acumulado.', 409);
      await run(db, 'INSERT INTO loyalty_adjustments(employee_id,amount_cents,note,created_by,created_at) VALUES(?,?,?,?,?)',
        employeeId, amount, String(d.note ?? '').trim().slice(0, 160), String(d.created_by ?? 'Administrador').trim().slice(0, 80) || 'Administrador', now());
      console.log(JSON.stringify({ event: 'loyalty_adjustment', store: store.slug, employeeId, amount }));
      return json(await loyaltyProgress(db, config, employeeId));
    }
    if (path === '/api/loyalty/redeem' && method === 'POST') {
      const d = await body(req);
      const config = await first<Row>(db, 'SELECT * FROM loyalty_settings WHERE id=1');
      if (!config?.enabled) return err('O cartão fidelidade não está ativo.', 409);
      const employeeId = Number(d.employee_id);
      if (!await first(db, 'SELECT id FROM employees WHERE id=?', employeeId)) return err('Cliente não encontrado.', 404);
      const progress = await loyaltyProgress(db, config, employeeId);
      if (Number(progress.available) <= 0) return err('Ainda não há recompensa disponível para este cliente.', 409);
      const productId = d.product_id ? Number(d.product_id) : null;
      const product = productId ? await first<Row>(db, 'SELECT id,name,price_cents,stock FROM products WHERE id=?', productId) : null;
      if (productId && !product) return err('Produto não encontrado.', 404);
      const quantity = Number(d.quantity ?? 1);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_REDEEM_QUANTITY) return err(`Informe uma quantidade entre 1 e ${MAX_REDEEM_QUANTITY}.`);
      const cover = d.cover_cents === undefined || d.cover_cents === null ? null : Number(d.cover_cents);
      if (cover !== null && (!Number.isInteger(cover) || cover <= 0)) return err('Informe um valor de brinde válido.');
      if (product && Number(product.stock) < quantity) return err(`Estoque insuficiente para "${product.name}" (disponível: ${product.stock}).`, 409);
      const stamp = now();
      const createdBy = String(d.created_by ?? 'Administrador').trim().slice(0, 80) || 'Administrador';
      const note = String(d.note ?? '').trim().slice(0, 160);
      const redemption = db.prepare('INSERT INTO loyalty_redemptions(employee_id,product_id,redeemed_at,created_by,note) VALUES(?,?,?,?,?)')
        .bind(employeeId, productId, stamp, createdBy, note);
      const split = product ? splitRedemption(Number(product.price_cents), quantity, cover) : null;
      if (product && split && split.extra > 0) {
        // O que passa do brinde vira venda: baixa o estoque, conta no próximo cartão e fica pago ou no fiado.
        if (d.payment_status !== 'paid' && d.payment_status !== 'pending') return err('Informe se a diferença foi paga ou ficou devendo.');
        const lite = store.store_type === 'lite', saleId = await newId(db, 'sales');
        const preStatements = [redemption];
        if (!lite && d.payment_status === 'paid') {
          const paymentId = await newId(db, 'payments');
          preStatements.push(db.prepare('INSERT INTO payments(id,employee_id,amount_cents,method,received_by,notes,balance_after_cents,created_at) VALUES(?,?,?,?,?,?,?,?)')
            .bind(paymentId, employeeId, split.extra, 'Dinheiro', createdBy, `Diferença do brinde (Venda #${saleId})`, await balance(db, employeeId), stamp));
        }
        await createSale(db, { employee_id: employeeId, items: [{ product_id: Number(product.id), quantity }], created_by: createdBy, saleId, preStatements, chargeCents: split.extra,
          payment_status: lite ? d.payment_status : undefined,
          notes: `Diferença do brinde: ${quantity} × ${product.name} (total ${formatBRL(split.total)}, brinde ${formatBRL(split.covered)})` });
      } else {
        const statements: D1PreparedStatement[] = [redemption];
        if (product) {
          const before = Number(product.stock), after = before - quantity;
          statements.push(db.prepare('UPDATE products SET stock=?,updated_at=? WHERE id=?').bind(after, stamp, productId),
            db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)`)
              .bind(productId, 'sale', -quantity, before, after, `Resgate de fidelidade (${String(config.reward_label ?? '1 lanche')})`, createdBy, stamp));
        }
        await batch(db, statements);
      }
      return json(await loyaltyProgress(db, config, employeeId));
    }
    if (path === '/api/products' && method === 'GET') return json(await all(db, 'SELECT * FROM products ORDER BY category,name'));
    if (path === '/api/products' && method === 'POST') {
      const d = await body(req), stamp = now(), id = await newId(db, 'products');
      if (!String(d.name ?? '').trim()) return err('Nome do produto é obrigatório.');
      if (!String(d.category ?? '').trim()) return err('Categoria é obrigatória.');
      const price = Math.round(Number(d.price_cents)), stock = Math.max(0, Math.round(Number(d.stock ?? 0)));
      if (!Number.isFinite(price) || price < 0) return err('Preço inválido.');
      const newCost = parseCost(d.cost_cents); if (newCost === false) return err('Custo de compra inválido.');
      const stmts = [db.prepare(`INSERT INTO products(id,name,description,category,image_url,price_cents,cost_cents,stock,min_stock,available,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(id, d.name.trim(), String(d.description ?? '').trim(), d.category.trim(), String(d.image_url ?? ''), price, newCost ?? null, stock, Math.max(0, Number(d.min_stock ?? 5)), d.available ? 1 : 0, stamp, stamp)];
      if (stock) stmts.push(db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,created_by,created_at) VALUES(?,'entry',?,0,?,'Cadastro inicial do produto',?,?)`).bind(id, stock, stock, d.created_by ?? 'Administrador', stamp));
      await batch(db, stmts); return json(await first(db, 'SELECT * FROM products WHERE id=?', id), 201);
    }
    if (match && match[1] === 'products' && !match[3] && method === 'DELETE') {
      const id=Number(match[2]),product=await first<Row>(db,'SELECT id FROM products WHERE id=?',id);
      if(!product)return err('Produto não encontrado.',404);
      const used=await first(db,'SELECT id FROM sale_items WHERE product_id=? LIMIT 1',id);
      if(used)return err('Este produto aparece no histórico de vendas e não pode ser excluído. Você pode pausá-lo no catálogo.',409);
      await batch(db,[db.prepare('DELETE FROM price_history WHERE product_id=?').bind(id),db.prepare('DELETE FROM stock_movements WHERE product_id=?').bind(id),db.prepare('DELETE FROM products WHERE id=?').bind(id)]);
      return json({deleted:true});
    }
    if (match && match[1] === 'products' && !match[3] && method === 'PUT') {
      const id = Number(match[2]), old = await first<Row>(db, 'SELECT * FROM products WHERE id=?', id); if (!old) return err('Produto não encontrado.',404);
      const d = await body(req), price = Math.round(Number(d.price_cents ?? old.price_cents)), stamp = now();
      if (!Number.isFinite(price) || price < 0) return err('Preço inválido.');
      const editedCost = parseCost(d.cost_cents); if (editedCost === false) return err('Custo de compra inválido.');
      // Correção pedida pela dona (ex.: informou o total no lugar do unitário): única forma de reescrever o custo congelado.
      const fixPastSales = d.apply_cost_to_past_sales === true && editedCost !== undefined;
      const stmts: D1PreparedStatement[] = [];
      if (price !== Number(old.price_cents)) stmts.push(db.prepare(`INSERT INTO price_history(product_id,old_price_cents,new_price_cents,reason,changed_by,created_at) VALUES(?,?,?,?,?,?)`).bind(id, old.price_cents, price, d.price_reason ?? 'Alteração de tabela de preços', d.changed_by ?? 'Administrador', stamp));
      stmts.push(db.prepare(`UPDATE products SET name=?,description=?,category=?,image_url=?,price_cents=?,cost_cents=?,min_stock=?,available=?,updated_at=? WHERE id=?`).bind(
        String(d.name ?? old.name).trim(), String(d.description ?? old.description), String(d.category ?? old.category).trim(), String(d.image_url ?? old.image_url), price, editedCost === undefined ? (old.cost_cents ?? null) : editedCost, Math.max(0, Number(d.min_stock ?? old.min_stock)), d.available === undefined ? old.available : (d.available ? 1 : 0), stamp, id));
      if (fixPastSales) stmts.push(db.prepare('UPDATE sale_items SET unit_cost_cents=? WHERE product_id=?').bind(editedCost, id));
      await batch(db, stmts); return json(await first(db, 'SELECT * FROM products WHERE id=?', id));
    }
    if (path === '/api/price-history' && method === 'GET') {
      const pid = url.searchParams.get('productId');
      return json(await all(db, `SELECT ph.*,p.name product_name FROM price_history ph JOIN products p ON p.id=ph.product_id ${pid ? 'WHERE ph.product_id=?' : ''} ORDER BY ph.created_at DESC,ph.id DESC ${pid ? '' : 'LIMIT 100'}`, ...(pid ? [Number(pid)] : [])));
    }
    if (match && match[1] === 'products' && match[3] === 'stock' && method === 'POST') {
      const id = Number(match[2]), d = await body(req), p = await first<Row>(db, 'SELECT * FROM products WHERE id=?', id); if (!p) return err('Produto não encontrado.',404);
      if (!String(d.reason ?? '').trim()) return err('Justificativa da movimentação é obrigatória.');
      const before = Number(p.stock); let after: number;
      if (d.type === 'entry') { const q = Math.round(Number(d.quantity)); if (q <= 0) return err('Quantidade de entrada deve ser maior que zero.'); after = before + q; }
      else if (d.type === 'adjustment') { after = Math.round(Number(d.new_stock)); if (after < 0) return err('Novo estoque inválido.'); if (after === before) return err('A quantidade informada já é o estoque atual.'); }
      else return err('Tipo de movimentação inválido.');
      const stamp = now();
      const purchaseCost = d.type === 'entry' ? parseCost(d.unit_cost_cents) : undefined; if (purchaseCost === false) return err('Custo de compra inválido.');
      await batch(db,[db.prepare('UPDATE products SET stock=?,cost_cents=COALESCE(?,cost_cents),updated_at=? WHERE id=?').bind(after,purchaseCost ?? null,stamp,id),db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)`).bind(id,d.type,after-before,before,after,String(d.reason).trim(),d.created_by ?? 'Administrador',stamp)]);
      return json(await first(db,'SELECT * FROM products WHERE id=?',id));
    }
    if (path === '/api/stock-movements' && method === 'GET') return json(await all(db,`SELECT sm.*,p.name product_name,p.category product_category FROM stock_movements sm JOIN products p ON p.id=sm.product_id ORDER BY sm.created_at DESC,sm.id DESC LIMIT 200`));
    if (path === '/api/customers' && method === 'GET') return json(await all(db,`SELECT e.id,e.name,e.code,e.department,e.phone,e.email,e.active,e.created_at,COALESCE(s.total,0) total_consumed_cents,COALESCE(p.total,0) total_paid_cents,COALESCE(s.total,0)-COALESCE(p.total,0) balance_cents,MAX(s.last_sale,p.last_pay) last_activity_at FROM employees e LEFT JOIN (SELECT employee_id,SUM(total_cents) total,MAX(created_at) last_sale FROM sales WHERE status='active' GROUP BY employee_id)s ON s.employee_id=e.id LEFT JOIN (SELECT employee_id,SUM(amount_cents) total,MAX(created_at) last_pay FROM payments GROUP BY employee_id)p ON p.employee_id=e.id WHERE e.active=1 ORDER BY e.name COLLATE NOCASE`));
    if (path === '/api/customers' && method === 'POST') { const d=await body(req), name=String(d.name??'').trim().slice(0,120); if(!name)return err('Informe o nome do cliente.'); const existing=await first<Row>(db,'SELECT id,name,code,department,phone,email,active,created_at FROM employees WHERE lower(trim(name))=lower(trim(?)) AND active=1 ORDER BY id LIMIT 1',name); if(existing)return json(existing); const id=await newId(db,'employees'),code=`L${id}`; await run(db,`INSERT INTO employees(id,name,code,department,phone,email,pin,active,created_at) VALUES(?,?,?,'','','','1234',1,?)`,id,name,code,now()); return json(await first(db,'SELECT id,name,code,department,phone,email,active,created_at FROM employees WHERE id=?',id),201); }
    if (path === '/api/employees' && method === 'GET') return json(await all(db,EMPLOYEES_SQL));
    if (path === '/api/employees' && method === 'POST') {
      const d = await body(req); if (!String(d.name ?? '').trim()) return err('Nome do cliente é obrigatório.');
      const id = await newId(db,'employees'), code = String(d.code ?? `F${crypto.getRandomValues(new Uint16Array(1))[0]! % 900 + 100}`).trim().toUpperCase();
      await run(db,`INSERT INTO employees(id,name,code,department,phone,email,pin,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)`,id,d.name.trim(),code,String(d.department??''),String(d.phone??''),String(d.email??''),String(d.pin??'1234'),now());
      return json({...(await first(db,'SELECT id,name,code,department,phone,email,active,created_at FROM employees WHERE id=?',id)),total_consumed_cents:0,total_paid_cents:0,balance_cents:0,last_activity_at:null},201);
    }
    if (match && match[1] === 'employees' && !match[3] && method === 'PUT') {
      const id=Number(match[2]), old=await first<Row>(db,'SELECT * FROM employees WHERE id=?',Number(match[2])); if(!old)return err('Cliente não encontrado.',404);
      const d=await body(req); await run(db,'UPDATE employees SET name=?,code=?,department=?,phone=?,email=?,active=? WHERE id=?',String(d.name??old.name).trim(),String(d.code??old.code).trim().toUpperCase(),String(d.department??old.department),String(d.phone??old.phone),String(d.email??old.email),d.active?1:0,id);
      const updated=await first<Row>(db,'SELECT id,name,code,department,phone,email,active,created_at FROM employees WHERE id=?',id), b=await balance(db,id);
      return json({...updated,total_consumed_cents:(await first<{n:number}>(db,"SELECT COALESCE(SUM(total_cents),0) n FROM sales WHERE employee_id=? AND status='active'",id))?.n??0,total_paid_cents:(await first<{n:number}>(db,'SELECT COALESCE(SUM(amount_cents),0) n FROM payments WHERE employee_id=?',id))?.n??0,balance_cents:b,last_activity_at:null});
    }
    if (match && match[1] === 'employees' && match[3] === 'statement' && method === 'GET') {
      const id=Number(match[2]), emp=await first<Row>(db,'SELECT id,name,code,department,phone,email,active,created_at FROM employees WHERE id=?',id); if(!emp)return err('Cliente não encontrado.',404);
      const sr=await all<Row>(db,`${saleSelect} WHERE s.employee_id=? ORDER BY s.created_at,s.id`,id), sales=await saleRows(db,sr);
      const pays=await all<Row>(db,'SELECT p.*,e.name employee_name FROM payments p JOIN employees e ON e.id=p.employee_id WHERE p.employee_id=? ORDER BY p.created_at,p.id',id);
      const events=[...sales.map(s=>({kind:'sale' as const,created_at:String(s.created_at),sortId:Number(s.id),sale:s})),...pays.map(p=>({kind:'payment' as const,created_at:String(p.created_at),sortId:Number(p.id),payment:p}))].sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.sortId-b.sortId);
      let running=0,consumed=0,paid=0; const ledger=events.map(ev=>{if(ev.kind==='sale'){const amount=Number(ev.sale.total_cents),active=ev.sale.status==='active';if(active){running+=amount;consumed+=amount;}return{uid:`sale-${ev.sale.id}`,kind:'sale',created_at:ev.created_at,title:`Compra #${ev.sale.id}`,status:ev.sale.status,amount_cents:amount,running_balance_cents:running,sale:ev.sale};}const amount=Number(ev.payment.amount_cents);running-=amount;paid+=amount;return{uid:`pay-${ev.payment.id}`,kind:'payment',created_at:ev.created_at,title:`Pagamento (${ev.payment.method})`,amount_cents:amount,running_balance_cents:running,payment:ev.payment};});
      return json({employee:{...emp,total_consumed_cents:consumed,total_paid_cents:paid,balance_cents:consumed-paid,last_activity_at:ledger.at(-1)?.created_at??null},ledger:ledger.reverse()});
    }
    if (path === '/api/sales' && method === 'GET') return json(await saleRows(db,await all(db,`${saleSelect} ORDER BY s.created_at DESC,s.id DESC LIMIT 200`)));
    if (path === '/api/pending-sales' && method === 'GET') { if(store.store_type!=='lite')return err('Rota disponível apenas para lojas Lite.',404); return json(await saleRows(db,await all(db,`${saleSelect} WHERE s.status='active' AND s.payment_status='pending' ORDER BY s.created_at,s.id`))); }
    if (path === '/api/sales' && method === 'POST') { const d=await body(req), payment_status=store.store_type==='lite'?(d.payment_status==='paid'?'paid':'pending'):undefined; return json(await createSale(db,{employee_id:Number(d.employee_id),items:d.items,notes:String(d.notes??''),created_by:String(d.created_by??'Administrador'),payment_status}),201); }
    if (match && match[1] === 'sales' && match[3] === 'settle' && method === 'POST') { if(store.store_type!=='lite')return err('Quitação por venda disponível apenas para lojas Lite.',404); const id=Number(match[2]),sale=await first<Row>(db,"SELECT * FROM sales WHERE id=? AND status='active'",id); if(!sale)return err('Venda não encontrada ou inativa.',404); if(sale.payment_status!=='pending')return err('Esta venda não está pendente.',409); await run(db,"UPDATE sales SET payment_status='paid',paid_at=? WHERE id=? AND status='active' AND payment_status='pending'",now(),id); return json((await saleRows(db,await all(db,`${saleSelect} WHERE s.id=?`,id)))[0]); }
    if (match && match[1] === 'sales' && match[3] === 'cancel' && method === 'POST') {
      const id=Number(match[2]), d=await body(req), sale=await first<Row>(db,'SELECT * FROM sales WHERE id=?',id); if(!sale)return err('Venda não encontrada.'); if(sale.status!=='active')return err('Esta venda já foi cancelada ou corrigida anteriormente.');
      const items=await all<Row>(db,'SELECT * FROM sale_items WHERE sale_id=?',id), stamp=now(), actor=d.actor??'Administrador', reason=String(d.reason??'Cancelado pelo administrador').trim()||'Cancelamento administrativo'; const stmts:D1PreparedStatement[]=[];
      for(const it of items){const p=await first<{stock:number}>(db,'SELECT stock FROM products WHERE id=?',it.product_id);if(p){const before=Number(p.stock),after=before+Number(it.quantity);stmts.push(db.prepare('UPDATE products SET stock=?,updated_at=? WHERE id=?').bind(after,stamp,it.product_id),db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,reference_id,created_by,created_at) VALUES(?,'sale_reversal',?,?,?,?,?,?,?)`).bind(it.product_id,it.quantity,before,after,`Estorno por cancelamento da Venda #${id}: ${reason}`,id,actor,stamp));}}
      stmts.push(db.prepare('UPDATE sales SET status=?,cancelled_at=?,cancel_reason=? WHERE id=?').bind('cancelled',stamp,reason,id));await batch(db,stmts);return json((await saleRows(db,[await first(db,`${saleSelect} WHERE s.id=?`,id) as Row]))[0]);
    }
    if (match && match[1] === 'sales' && match[3] === 'edit' && method === 'POST') {
      if (store.store_type !== 'lite') return err('Edição direta disponível apenas para lojas Lite.', 404);
      const d = await body(req);
      return json(await editSale(db, Number(match[2]), { items: d.items, employee_id: d.employee_id, payment_status: d.payment_status, actor: String(d.actor ?? 'Administrador') }));
    }
    if (match && match[1] === 'sales' && match[3] === 'correct' && method === 'POST') {
      const id=Number(match[2]),d=await body(req),old=await first<Row>(db,'SELECT * FROM sales WHERE id=?',id);if(!old)return err('Venda original não encontrada.');if(old.status!=='active')return err('Esta venda já foi cancelada ou corrigida anteriormente.');
      const items=await all<Row>(db,'SELECT * FROM sale_items WHERE sale_id=?',id),stamp=now(),actor=String(d.actor??'Administrador'),reason=String(d.reason??'Correção de venda').trim();const stmts:D1PreparedStatement[]=[],credits=new Map<number,number>();
      for(const it of items){const pid=Number(it.product_id),p=await first<{stock:number}>(db,'SELECT stock FROM products WHERE id=?',pid);if(p){const before=Number(p.stock),after=before+Number(it.quantity);credits.set(pid,(credits.get(pid)??0)+Number(it.quantity));stmts.push(db.prepare('UPDATE products SET stock=?,updated_at=? WHERE id=?').bind(after,stamp,pid),db.prepare(`INSERT INTO stock_movements(product_id,type,quantity_delta,stock_before,stock_after,reason,reference_id,created_by,created_at) VALUES(?,'sale_reversal',?,?,?,?,?,?,?)`).bind(pid,it.quantity,before,after,`Estorno por correção da Venda #${id}: ${reason}`,id,actor,stamp));}}
      stmts.push(db.prepare("UPDATE sales SET status='corrected',cancelled_at=?,cancel_reason=? WHERE id=?").bind(stamp,reason,id));
      const result=await createSale(db,{employee_id:Number(d.employee_id??old.employee_id),items:d.items,notes:String(d.notes??''),created_by:actor,corrected_from_sale_id:id,stockCredits:credits,preStatements:stmts});return json(result,201);
    }
    if (path === '/api/payments' && method === 'GET') return json(await all(db,'SELECT p.*,e.name employee_name FROM payments p JOIN employees e ON e.id=p.employee_id ORDER BY p.created_at DESC,p.id DESC LIMIT 200'));
    if (path === '/api/payments' && method === 'POST') {
      const d=await body(req),id=Number(d.employee_id),amount=Math.round(Number(d.amount_cents));if(!Number.isFinite(amount)||amount<=0)return err('Valor do pagamento deve ser maior que zero.');const emp=await first<Row>(db,'SELECT id FROM employees WHERE id=?',id);if(!emp)return err('Cliente não encontrado.');
      const paymentId=await newId(db,'payments'),b=await balance(db,id)-amount;await run(db,'INSERT INTO payments(id,employee_id,amount_cents,method,received_by,notes,balance_after_cents,created_at) VALUES(?,?,?,?,?,?,?,?)',paymentId,id,amount,String(d.method??'Pix').trim(),String(d.received_by??'Administrador'),String(d.notes??''),b,now());return json(await first(db,'SELECT p.*,e.name employee_name FROM payments p JOIN employees e ON e.id=p.employee_id WHERE p.id=?',paymentId),201);
    }
    if (path === '/api/dashboard' && method === 'GET') {
      const rev=await first<{total:number}>(db,"SELECT COALESCE(SUM(total_cents),0) total FROM sales WHERE status='active'"),paid=await first<{total:number}>(db,'SELECT COALESCE(SUM(amount_cents),0) total FROM payments');
      const balances=await all<{balance:number}>(db,DASHBOARD_BALANCES_SQL);
      const low=await all(db,'SELECT * FROM products WHERE stock<=min_stock ORDER BY stock,name');
      const top=await all(db,DASHBOARD_TOP_SQL);
      const sr=await all(db,`${saleSelect} ORDER BY s.created_at DESC,s.id DESC LIMIT 6`),payments=await all(db,'SELECT p.*,e.name employee_name FROM payments p JOIN employees e ON e.id=p.employee_id ORDER BY p.created_at DESC,p.id DESC LIMIT 6');
      const pending=balances.reduce((sum,r)=>sum+Math.max(0,Number(r.balance)),0);
      return json({total_revenue_cents:Number(rev?.total??0),total_credit_sales_cents:Number(rev?.total??0),total_received_cents:Number(paid?.total??0),total_pending_cents:pending,debtors_count:balances.filter(r=>Number(r.balance)>0).length,low_stock_products:low,top_products:top,recent_sales:await saleRows(db,sr),recent_payments:payments});
    }
    if (path === '/api/profit-report' && method === 'GET') {
      const today = new Date(), start = String(url.searchParams.get('startDate') ?? new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10)), end = String(url.searchParams.get('endDate') ?? today.toISOString().slice(0, 10));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return err('Período inválido.');
      const from = `${start}T00:00:00.000Z`, to = `${end}T23:59:59.999Z`;
      // "Custo atual" preenche só as vendas antigas sem custo registrado; nunca altera o que foi congelado na venda.
      const cost = url.searchParams.get('useCurrentCost') === '1' ? 'COALESCE(si.unit_cost_cents,p.cost_cents)' : 'si.unit_cost_cents';
      const metrics = `SUM(si.quantity) units,SUM(si.subtotal_cents) revenue_cents,SUM(CASE WHEN ${cost} IS NOT NULL THEN si.subtotal_cents ELSE 0 END) revenue_with_cost_cents,SUM(CASE WHEN ${cost} IS NOT NULL THEN ${cost}*si.quantity ELSE 0 END) cost_cents,SUM(CASE WHEN ${cost} IS NULL THEN 1 ELSE 0 END) lines_without_cost`;
      const base = `FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id WHERE s.status='active' AND s.created_at>=? AND s.created_at<=?`;
      const byProduct = await all<Row>(db, `SELECT si.product_id,si.product_name,${metrics} ${base} GROUP BY si.product_id,si.product_name ORDER BY revenue_cents DESC`, from, to);
      const byDay = await all<Row>(db, `SELECT substr(s.created_at,1,10) day,${metrics} ${base} GROUP BY substr(s.created_at,1,10) ORDER BY day`, from, to);
      const sum = (rows: Row[], key: string) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
      const withProfit = (row: Row) => ({ ...row, profit_cents: Number(row.revenue_with_cost_cents) - Number(row.cost_cents) });
      const revenue = sum(byProduct, 'revenue_cents'), revenueWithCost = sum(byProduct, 'revenue_with_cost_cents'), totalCost = sum(byProduct, 'cost_cents');
      return json({ start_date: start, end_date: end, use_current_cost: url.searchParams.get('useCurrentCost') === '1', revenue_cents: revenue, revenue_with_cost_cents: revenueWithCost, revenue_without_cost_cents: revenue - revenueWithCost, cost_cents: totalCost, profit_cents: revenueWithCost - totalCost, products_without_cost: byProduct.filter((row) => Number(row.lines_without_cost) > 0).length, by_product: byProduct.map(withProfit), by_day: byDay.map(withProfit) });
    }
    if (path === '/api/reports' && method === 'GET') {
      const today=new Date(),start=String(url.searchParams.get('startDate')??new Date(today.getFullYear(),today.getMonth(),1).toISOString().slice(0,10)),end=String(url.searchParams.get('endDate')??today.toISOString().slice(0,10)),from=`${start}T00:00:00.000Z`,to=`${end}T23:59:59.999Z`;
      const sales=await saleRows(db,await all(db,`${saleSelect} WHERE s.created_at>=? AND s.created_at<=? ORDER BY s.created_at DESC,s.id DESC`,from,to));
      const payments=await all(db,'SELECT p.*,e.name employee_name FROM payments p JOIN employees e ON e.id=p.employee_id WHERE p.created_at>=? AND p.created_at<=? ORDER BY p.created_at DESC,p.id DESC',from,to);
      const movements=await all(db,'SELECT sm.*,p.name product_name,p.category product_category FROM stock_movements sm JOIN products p ON p.id=sm.product_id WHERE sm.created_at>=? AND sm.created_at<=? ORDER BY sm.created_at DESC,sm.id DESC',from,to);
      const top=await all(db,`SELECT si.product_id,si.product_name,COALESCE(p.category,'Outros') category,SUM(si.quantity) units_sold,SUM(si.subtotal_cents) revenue_cents FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id WHERE s.status='active' AND s.created_at>=? AND s.created_at<=? GROUP BY si.product_id,si.product_name ORDER BY units_sold DESC,revenue_cents DESC`,from,to);
      const emps=await all<Row>(db,'SELECT id,name,department FROM employees ORDER BY name'),balanceRows=await all<{id:number;b:number}>(db,`SELECT e.id,COALESCE(s.total,0)-COALESCE(p.total,0) b FROM employees e LEFT JOIN (SELECT employee_id,SUM(total_cents) total FROM sales WHERE status='active' GROUP BY employee_id)s ON s.employee_id=e.id LEFT JOIN (SELECT employee_id,SUM(amount_cents) total FROM payments GROUP BY employee_id)p ON p.employee_id=e.id`),balanceById=new Map(balanceRows.map(r=>[Number(r.id),Number(r.b)])),cons=await all<Row>(db,"SELECT employee_id,SUM(total_cents) total,COUNT(*) cnt FROM sales WHERE status='active' AND created_at>=? AND created_at<=? GROUP BY employee_id",from,to),pay=await all<Row>(db,'SELECT employee_id,SUM(amount_cents) total FROM payments WHERE created_at>=? AND created_at<=? GROUP BY employee_id',from,to);
      const consumption=[];let pending=0;for(const e of emps){const c=cons.find(r=>r.employee_id===e.id),p=pay.find(r=>r.employee_id===e.id),b=balanceById.get(Number(e.id))??0;if(b>0)pending+=b;consumption.push({employee_id:e.id,employee_name:e.name,department:e.department,period_consumed_cents:Number(c?.total??0),period_paid_cents:Number(p?.total??0),current_balance_cents:b,purchases_count:Number(c?.cnt??0)});}
      const active=sales.filter(s=>s.status==='active');return json({start_date:start,end_date:end,total_sales_cents:active.reduce((s,r)=>s+Number(r.total_cents),0),active_sales_count:active.length,cancelled_sales_count:sales.length-active.length,total_received_cents:payments.reduce((s,r)=>s+Number(r.amount_cents),0),payments_count:payments.length,overall_pending_cents:pending,employee_consumption:consumption,top_products:top,sales,payments,stock_movements:movements,closures:await all(db,'SELECT * FROM period_closures ORDER BY created_at DESC,id DESC LIMIT 20')});
    }
    if(path==='/api/closures'&&method==='POST'){
      const d=await body(req);if(!d.period_label||!d.start_date||!d.end_date)return err('Informe rótulo e intervalo de datas do fechamento.');const from=`${d.start_date}T00:00:00.000Z`,to=`${d.end_date}T23:59:59.999Z`;
      const ss=await first<{n:number}>(db,"SELECT COALESCE(SUM(total_cents),0) n FROM sales WHERE status='active' AND created_at>=? AND created_at<=?",from,to),pp=await first<{n:number}>(db,'SELECT COALESCE(SUM(amount_cents),0) n FROM payments WHERE created_at>=? AND created_at<=?',from,to),bs=await all<Row>(db,`SELECT COALESCE(s.total,0)-COALESCE(p.total,0) b FROM employees e LEFT JOIN (SELECT employee_id,SUM(total_cents) total FROM sales WHERE status='active' GROUP BY employee_id)s ON s.employee_id=e.id LEFT JOIN (SELECT employee_id,SUM(amount_cents) total FROM payments GROUP BY employee_id)p ON p.employee_id=e.id`),pending=bs.reduce((s,r)=>s+Math.max(0,Number(r.b)),0);
      const id=await newId(db,'period_closures');await run(db,'INSERT INTO period_closures(id,period_label,start_date,end_date,total_sales_cents,total_received_cents,total_pending_cents,notes,closed_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',id,String(d.period_label).trim(),String(d.start_date),String(d.end_date),Number(ss?.n??0),Number(pp?.n??0),pending,String(d.notes??''),String(d.closed_by??'Administrador'),now());return json(await first(db,'SELECT * FROM period_closures WHERE id=?',id),201);
    }
    return err('Rota não encontrada.',404);
  } catch (error) {
    const message=error instanceof Error?error.message:'Erro interno.';
    return err(message, message.includes('UNIQUE')?409:500);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url=new URL(request.url);
    if(env.CANONICAL_STORE_URL)return Response.redirect(env.CANONICAL_STORE_URL,308);
    if(url.pathname.startsWith('/api/admin/'))return handlePlatformApi(request,env);
    let storeSlug='marlene',apiRequest=request;
    if(url.pathname.startsWith('/s/')){
      const match=url.pathname.match(/^\/s\/([a-z0-9-]+)(\/.*)?$/);
      if(!match)return json({error:'Endereço de loja inválido.'},404);
      storeSlug=match[1]!;
      const store=await findStore(env.DB,storeSlug);
      if(!store)return json({error:'Loja não encontrada.'},404);
      const remainder=match[2]??'';
      if(remainder==='/manifest.webmanifest')return new Response(JSON.stringify({id:`/s/${storeSlug}/`,name:store.store_name,short_name:store.store_name.slice(0,24),description:'Gestão simples de vendas e estoque.',start_url:`/s/${storeSlug}/`,scope:`/s/${storeSlug}/`,display:'standalone',display_override:['standalone','minimal-ui'],orientation:'portrait-primary',background_color:'#f8fafc',theme_color:'#047857',icons:[{src:'/icons/icon-192.png',sizes:'192x192',type:'image/png',purpose:'any'},{src:'/icons/icon-512.png',sizes:'512x512',type:'image/png',purpose:'any'},{src:'/icons/icon-512.png',sizes:'512x512',type:'image/png',purpose:'maskable'}]}),{headers:{'Content-Type':'application/manifest+json; charset=utf-8','Cache-Control':'public, max-age=3600'}});
      if(remainder.startsWith('/api/')){
        url.pathname=remainder;
        apiRequest=new Request(url,request);
        return handleApi(apiRequest,env,store,env.DB);
      }
      url.pathname='/';
      return env.ASSETS.fetch(new Request(url,request));
    }
    if(url.pathname.startsWith('/api/')){
      const store=await findStore(env.DB,storeSlug);
      if(!store)return json({error:'Loja não encontrada.'},404);
      return handleApi(apiRequest,env,store,env.DB);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
