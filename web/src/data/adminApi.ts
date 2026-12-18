import { apiUrl } from "./api";

/**
 * Client of /api/admin/* (docs/ANALYTICS.md). Only the signed HttpOnly `bgp_admin` cookie authenticates:
 * requests are same-origin with credentials; nothing is kept in JS-accessible storage.
 * Responses are normalised defensively (missing numbers -> 0, missing lists -> []).
 */

/** The session is missing or expired (HTTP 401): show the login form. */
export class AdminAuthError extends Error {
  constructor() {
    super("admin: unauthorized");
    this.name = "AdminAuthError";
  }
}

export class AdminHttpError extends Error {
  constructor(
    public status: number,
    /** Parsed JSON error body when the server sent one (e.g. 409 {detail, current}). */
    public body: unknown = null,
  ) {
    super(`admin: HTTP ${status}`);
    this.name = "AdminHttpError";
  }
}

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(apiUrl(path), {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new AdminAuthError();
  if (!res.ok) {
    let errBody: unknown = null;
    try {
      errBody = await res.json();
    } catch {
      /* no JSON body */
    }
    throw new AdminHttpError(res.status, errBody);
  }
  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export type LoginOutcome = "ok" | "bad_password" | "rate_limited" | "disabled" | "error";

/** POST /api/admin/login {password}. */
export async function adminLogin(password: string): Promise<LoginOutcome> {
  try {
    await request("POST", "/api/admin/login", { password });
    return "ok";
  } catch (e) {
    if (e instanceof AdminAuthError) return "bad_password";
    if (e instanceof AdminHttpError) {
      if (e.status === 429) return "rate_limited";
      if (e.status === 503 || e.status === 404) return "disabled";
    }
    return "error";
  }
}

export async function adminLogout(): Promise<void> {
  try {
    await request("POST", "/api/admin/logout");
  } catch {
    /* the cookie expires anyway */
  }
}

export interface AdminFilterOptions {
  platforms: string[];
  langs: string[];
  sourceKinds: string[];
  sources: string[];
  campaigns: string[];
}

const strings = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string" && x !== "");

/** GET /api/admin/filters -> {platforms, langs, source_kinds, sources, campaigns}: string lists. */
export async function getFilters(): Promise<AdminFilterOptions> {
  const d = obj(await request("GET", "/api/admin/filters"));
  return {
    platforms: strings(d.platforms),
    langs: strings(d.langs),
    sourceKinds: strings(d.source_kinds),
    sources: strings(d.sources),
    campaigns: strings(d.campaigns),
  };
}

export interface AdminQuery {
  from: string;
  to: string;
  platform: string;
  lang: string;
  sourceKind: string;
  source: string;
  campaign: string;
  /** One UI toggle: sends both include_test and include_automated. */
  includeTest: boolean;
}

function queryString(q: AdminQuery, extra: Record<string, string | number> = {}): string {
  const p = new URLSearchParams();
  p.set("from", q.from);
  p.set("to", q.to);
  if (q.platform) p.set("platform", q.platform);
  if (q.lang) p.set("lang", q.lang);
  if (q.sourceKind) p.set("source_kind", q.sourceKind);
  if (q.source) p.set("source", q.source);
  if (q.campaign) p.set("campaign", q.campaign);
  if (q.includeTest) {
    p.set("include_test", "true");
    p.set("include_automated", "true");
  }
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  return p.toString();
}

export interface Kpi {
  users: number;
  usersTg: number;
  usersAnon: number;
  sessions: number;
  botStarts: number;
  miniappOpens: number;
  siteOpens: number;
  catalogLoads: number;
  cartAddUsers: number;
  shareLinks: number;
  importsOk: number;
  returning: number;
  /** Visitors whose first_seen is inside the period / active ones that were first seen earlier. */
  newUsers: number;
  returningUsers: number;
}

export interface SeriesPoint {
  /** ISO start of the bucket in Europe/Sofia (with offset). */
  t: string;
  users: number;
  sessions: number;
  cartUsers: number;
  botStarts: number;
  miniappOpens: number;
  siteOpens: number;
}

export interface Series {
  /** "hour" for a one-day period, otherwise "day". */
  bucket: "hour" | "day";
  points: SeriesPoint[];
  /** Same length as `points`, aligned by index (padded with zeros / truncated on DST days). */
  previousPoints: SeriesPoint[];
}

/** Distinct users per funnel step (each step counted independently). */
export interface Funnel {
  opened: number;
  catalogLoaded: number;
  offerView: number;
  cartAdd: number;
  shareLinkCreated: number;
}

export interface SourceRow {
  kind: string;
  source: string | null;
  campaign: string | null;
  users: number;
  sessions: number;
  cartUsers: number;
  newUsers: number;
  previousUsers: number;
}

export interface PlatformRow {
  platform: string;
  users: number;
  sessions: number;
  previousUsers: number;
  previousSessions: number;
}

export interface Metrics {
  kpi: Kpi;
  /** KPI of the previous period of equal length (same filters). */
  previous: Kpi;
  previousRange: { from: string; to: string };
  series: Series;
  funnel: Funnel;
  previousFunnel: Funnel;
  sources: SourceRow[];
  platforms: PlatformRow[];
  topOffers: { offerId: string; chain: string | null; views: number; adds: number }[];
  zeroQueries: { query: string; count: number }[];
  errors: AdminError[];
}

/** One group of app_error events (same name/where/message/source/file/line). Legacy rows lack the details. */
export interface AdminError {
  name: string;
  where: string;
  message: string | null;
  source: string | null;
  file: string | null;
  line: number | null;
  col: number | null;
  count: number;
  lastSeen: string | null;
  stack: string | null;
  path: string | null;
  /** Probably browser/extension noise (ScriptError, ResizeObserver, external scripts). */
  noise: boolean;
}

function toKpi(d: Record<string, unknown>): Kpi {
  const u = obj(d.users);
  return {
    users: num(u.total),
    usersTg: num(u.tg),
    usersAnon: num(u.anon),
    sessions: num(d.sessions),
    botStarts: num(d.bot_starts),
    miniappOpens: num(d.miniapp_opens),
    siteOpens: num(d.site_opens),
    catalogLoads: num(d.catalog_loads),
    cartAddUsers: num(d.cart_add_users),
    shareLinks: num(d.share_links),
    importsOk: num(d.imports_successful),
    returning: num(d.returning_visitors),
    newUsers: num(d.new_users),
    returningUsers: num(d.returning_users),
  };
}

function toPoints(v: unknown): SeriesPoint[] {
  return arr(v).map((x) => {
    const o = obj(x);
    return {
      t: str(o.t) ?? "",
      users: num(o.users),
      sessions: num(o.sessions),
      cartUsers: num(o.cart_users),
      botStarts: num(o.bot_starts),
      miniappOpens: num(o.miniapp_opens),
      siteOpens: num(o.site_opens),
    };
  });
}

function toFunnel(v: unknown): Funnel {
  const o = obj(v);
  return {
    opened: num(o.opened),
    catalogLoaded: num(o.catalog_loaded),
    offerView: num(o.offer_view),
    cartAdd: num(o.cart_add),
    shareLinkCreated: num(o.share_link_created),
  };
}

/** Merges the two backend top lists (viewed / carted, {offer_id, chain, category, count}) by offer. */
function mergeTop(d: Record<string, unknown>): Metrics["topOffers"] {
  const map = new Map<string, Metrics["topOffers"][number]>();
  const add = (list: unknown, field: "views" | "adds") => {
    for (const x of arr(list)) {
      const o = obj(x);
      const offerId = str(o.offer_id);
      if (!offerId) continue;
      const key = `${str(o.chain) ?? ""}|${offerId}`;
      const row = map.get(key) ?? { offerId, chain: str(o.chain), views: 0, adds: 0 };
      row[field] += num(o.count);
      map.set(key, row);
    }
  };
  add(d.viewed, "views");
  add(d.carted, "adds");
  return [...map.values()].sort((a, b) => b.views + b.adds - (a.views + a.adds));
}

/**
 * GET /api/admin/metrics?from&to&platform&lang&source_kind&source&campaign&include_test&include_automated.
 * Response: {period, users:{total,tg,anon}, sessions, bot_starts, miniapp_opens, site_opens,
 * catalog_loads, cart_add_users, share_links, imports_successful, returning_visitors,
 * new_users, returning_users, top_offers:{viewed[],carted[]}, zero_result_queries[], errors[] (with `noise`),
 * previous (KPI object of the previous equal-length period), previous_range:{from,to},
 * series:{bucket:"hour"|"day", points[], previous_points[]}, funnel:{current, previous},
 * sources[], platforms[]}.
 */
export async function getMetrics(q: AdminQuery): Promise<Metrics> {
  const d = obj(await request("GET", `/api/admin/metrics?${queryString(q)}`));
  const range = obj(d.previous_range);
  const series = obj(d.series);
  const funnel = obj(d.funnel);
  return {
    kpi: toKpi(d),
    previous: toKpi(obj(d.previous)),
    previousRange: { from: str(range.from) ?? "", to: str(range.to) ?? "" },
    series: {
      bucket: series.bucket === "hour" ? "hour" : "day",
      points: toPoints(series.points),
      previousPoints: toPoints(series.previous_points),
    },
    funnel: toFunnel(funnel.current),
    previousFunnel: toFunnel(funnel.previous),
    sources: arr(d.sources).map((x) => {
      const o = obj(x);
      return {
        kind: str(o.kind) ?? "unknown",
        source: str(o.source),
        campaign: str(o.campaign),
        users: num(o.users),
        sessions: num(o.sessions),
        cartUsers: num(o.cart_users),
        newUsers: num(o.new_users),
        previousUsers: num(o.previous_users),
      };
    }),
    platforms: arr(d.platforms).map((x) => {
      const o = obj(x);
      return {
        platform: str(o.platform) ?? "",
        users: num(o.users),
        sessions: num(o.sessions),
        previousUsers: num(o.previous_users),
        previousSessions: num(o.previous_sessions),
      };
    }),
    topOffers: mergeTop(obj(d.top_offers)),
    zeroQueries: arr(d.zero_result_queries).map((x) => {
      const o = obj(x);
      return { query: str(o.query) ?? "", count: num(o.count) };
    }),
    errors: arr(d.errors).map((x) => {
      const o = obj(x);
      return {
        name: str(o.name) ?? "",
        where: str(o.where) ?? "",
        message: str(o.message),
        source: str(o.source),
        file: str(o.file),
        line: typeof o.line === "number" ? o.line : null,
        col: typeof o.col === "number" ? o.col : null,
        count: num(o.count),
        lastSeen: str(o.last_seen),
        stack: str(o.stack),
        path: str(o.path),
        noise: o.noise === true,
      };
    }),
  };
}

export interface AdminUser {
  id: string;
  kind: "tg" | "anon";
  tgId: number | null;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  language: string | null;
  firstSeen: string | null;
  lastSeen: string | null;
  /** Human-readable first source, null when unknown. */
  firstSource: string | null;
  sessions: number;
  cartAdds: number;
}

/** Source object {kind, source, medium, campaign, placement} (nullable parts) -> readable label or null. */
function sourceLabel(v: unknown): string | null {
  const o = obj(v);
  if (!Object.keys(o).length || o.kind === "unknown") return null;
  const parts = [str(o.source), str(o.campaign), str(o.placement)].filter((x): x is string => x !== null);
  return parts.length ? parts.join(" / ") : str(o.kind);
}

function toUser(x: unknown): AdminUser {
  const o = obj(x);
  const tgId = typeof o.tg_id === "number" ? o.tg_id : null;
  const kind = o.kind === "tg" && o.is_anonymous !== true ? "tg" : "anon";
  return {
    id: str(o.visitor_id) ?? "",
    kind,
    tgId,
    username: str(o.username),
    firstName: str(o.first_name),
    lastName: str(o.last_name),
    language: str(o.language),
    firstSeen: str(o.first_seen),
    lastSeen: str(o.last_seen),
    firstSource: sourceLabel(o.first_source),
    sessions: num(o.sessions),
    cartAdds: num(o.cart_adds),
  };
}

export const USERS_PAGE_SIZE = 20;

export interface UsersPage {
  total: number;
  items: AdminUser[];
}

/** JSON body of POST /api/admin/users/search: same filters as the query string, plus q. */
function searchBody(q: AdminQuery, search: string, limit: number, offset: number): Record<string, unknown> {
  const b: Record<string, unknown> = { q: search, from: q.from, to: q.to, limit, offset };
  if (q.platform) b.platform = q.platform;
  if (q.lang) b.lang = q.lang;
  if (q.sourceKind) b.source_kind = q.sourceKind;
  if (q.source) b.source = q.source;
  if (q.campaign) b.campaign = q.campaign;
  if (q.includeTest) {
    b.include_test = true;
    b.include_automated = true;
  }
  return b;
}

/**
 * Without search text: GET /api/admin/users?...&limit&offset. With search text: POST
 * /api/admin/users/search (JSON body) so that personal search terms never reach URLs or access
 * logs. Both -> {total, limit, offset, items[]}; page is 1-based.
 */
export async function getUsers(q: AdminQuery, search: string, page: number): Promise<UsersPage> {
  const limit = USERS_PAGE_SIZE;
  const offset = Math.max(0, page - 1) * USERS_PAGE_SIZE;
  const text = search.trim();
  const d = obj(
    text
      ? await request("POST", "/api/admin/users/search", searchBody(q, text, limit, offset))
      : await request("GET", `/api/admin/users?${queryString(q, { limit, offset })}`),
  );
  const items = arr(d.items).map(toUser);
  return { total: num(d.total), items };
}

export interface UserCard {
  user: AdminUser;
  sessions: { id: string; platform: string; startedAt: string | null; source: string | null; inherited: boolean; lang: string | null }[];
  events: { ts: string | null; name: string; platform: string | null; props: string }[];
}

/**
 * GET /api/admin/users/<id> -> flat profile {visitor_id, kind, is_anonymous, tg_id, username, ...,
 * first_source, is_test} plus sessions[{session_id, ...}] and events[] (newest first, capped).
 * `sessions` / `cartAdds` of the profile are derived from the returned lists.
 */
export async function getUser(id: string): Promise<UserCard> {
  const d = obj(await request("GET", `/api/admin/users/${encodeURIComponent(id)}`));
  const sessionList = arr(d.sessions);
  const eventList = arr(d.events);
  const user = toUser(d);
  user.sessions = sessionList.length;
  user.cartAdds = eventList.filter((e) => obj(e).name === "cart_add").length;
  return {
    user,
    sessions: sessionList.map((x) => {
      const o = obj(x);
      return {
        id: str(o.session_id) ?? "",
        platform: str(o.platform) ?? "",
        startedAt: str(o.started_at),
        source: sourceLabel(o.source),
        inherited: o.source_inherited === true,
        lang: str(o.lang),
      };
    }),
    events: eventList.map((x) => {
      const o = obj(x);
      const props = obj(o.props);
      return {
        ts: str(o.ts),
        name: str(o.name) ?? "",
        platform: str(o.platform),
        props: Object.keys(props).length ? JSON.stringify(props) : "",
      };
    }),
  };
}

/** DELETE /api/admin/users/<id>: removes the visitor, sessions and events. */
export async function deleteUser(id: string): Promise<void> {
  await request("DELETE", `/api/admin/users/${encodeURIComponent(id)}`);
}

// ---- "Сбор данных" (docs/API.md: /api/admin/collection) -------------------------------------

export type CollectionDays = 7 | 30 | 90;

export interface ChainSchedule {
  enabled: boolean;
  slots: string[];
  source: "config" | "admin";
  revision: number;
  updatedAt: string | null;
}

export interface CollectionRun {
  startedAt: string | null;
  finishedAt: string | null;
  status: string;
  scheduled: boolean;
  offersCount: number | null;
  activeCount: number | null;
  error: string | null;
  durationS: number | null;
}

export interface RecentRun extends CollectionRun {
  id: number;
  chain: string;
}

export interface PeriodStats {
  runs: number;
  ok: number;
  suspicious: number;
  failed: number;
  running: number;
  successRate: number | null;
  avgDurationS: number | null;
  avgOffers: number | null;
}

export interface CollectRequestInfo {
  requestedAt: string | null;
  claimedAt: string | null;
  finishedAt: string | null;
  status: string | null;
}

export interface ChainCollection {
  chain: string;
  configEnabled: boolean;
  schedule: ChainSchedule;
  configSlots: string[];
  nextSlotAt: string | null;
  lastRun: CollectionRun | null;
  lastOkAt: string | null;
  stale: boolean;
  period: PeriodStats;
  pendingRequest: { id: number; requestedAt: string | null } | null;
  lastRequest: CollectRequestInfo | null;
  series: { startedAt: string; status: string; offersCount: number | null; activeCount: number | null }[];
}

export interface CollectionData {
  now: string | null;
  chains: ChainCollection[];
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function toSchedule(v: unknown): ChainSchedule {
  const o = obj(v);
  return {
    enabled: o.enabled === true,
    slots: strings(o.slots),
    source: o.source === "admin" ? "admin" : "config",
    revision: num(o.revision),
    updatedAt: str(o.updated_at),
  };
}

function toRun(v: unknown): CollectionRun {
  const o = obj(v);
  return {
    startedAt: str(o.started_at),
    finishedAt: str(o.finished_at),
    status: str(o.status) ?? "",
    scheduled: o.scheduled === true,
    offersCount: numOrNull(o.offers_count),
    activeCount: numOrNull(o.active_count),
    error: str(o.error),
    durationS: numOrNull(o.duration_s),
  };
}

function toChainCollection(v: unknown): ChainCollection {
  const o = obj(v);
  const p = obj(o.period);
  const pend = obj(o.pending_request);
  const lr = obj(o.last_request);
  return {
    chain: str(o.chain) ?? "",
    configEnabled: o.config_enabled !== false,
    schedule: toSchedule(o.schedule),
    configSlots: strings(o.config_slots),
    nextSlotAt: str(o.next_slot_at),
    lastRun: o.last_run ? toRun(o.last_run) : null,
    lastOkAt: str(o.last_ok_at),
    stale: o.stale === true,
    period: {
      runs: num(p.runs),
      ok: num(p.ok),
      suspicious: num(p.suspicious),
      failed: num(p.failed),
      running: num(p.running),
      successRate: numOrNull(p.success_rate),
      avgDurationS: numOrNull(p.avg_duration_s),
      avgOffers: numOrNull(p.avg_offers),
    },
    pendingRequest: o.pending_request ? { id: num(pend.id), requestedAt: str(pend.requested_at) } : null,
    lastRequest: o.last_request
      ? {
          requestedAt: str(lr.requested_at),
          claimedAt: str(lr.claimed_at),
          finishedAt: str(lr.finished_at),
          status: str(lr.status),
        }
      : null,
    series: arr(o.series).map((x) => {
      const s = obj(x);
      return {
        startedAt: str(s.started_at) ?? "",
        status: str(s.status) ?? "",
        offersCount: numOrNull(s.offers_count),
        activeCount: numOrNull(s.active_count),
      };
    }),
  };
}

/** GET /api/admin/collection?days=7|30|90. */
export async function getCollection(days: CollectionDays): Promise<CollectionData> {
  const d = obj(await request("GET", `/api/admin/collection?days=${days}`));
  return { now: str(d.now), chains: arr(d.chains).map(toChainCollection) };
}

export const RUNS_PAGE_SIZE = 20;

export interface RunsPage {
  total: number;
  items: RecentRun[];
}

/** GET /api/admin/collection/runs?days&chain&status&limit&offset -> {items, total, limit, offset}; page is 1-based. */
export async function getCollectionRuns(
  days: CollectionDays,
  chain: string,
  status: string,
  page: number,
): Promise<RunsPage> {
  const q = new URLSearchParams({
    days: String(days),
    limit: String(RUNS_PAGE_SIZE),
    offset: String(Math.max(0, page - 1) * RUNS_PAGE_SIZE),
  });
  if (chain) q.set("chain", chain);
  if (status) q.set("status", status);
  const d = obj(await request("GET", `/api/admin/collection/runs?${q.toString()}`));
  return {
    total: num(d.total),
    items: arr(d.items).map((x) => {
      const o = obj(x);
      return { ...toRun(o), id: num(o.id), chain: str(o.chain) ?? "" };
    }),
  };
}

/** Result of a schedule write: saved, changed elsewhere (409, with the current schedule) or rejected (422). */
export type ScheduleOutcome =
  | { kind: "ok"; schedule: ChainSchedule }
  | { kind: "stale"; current: ChainSchedule | null }
  | { kind: "invalid"; detail: string };

async function scheduleCall(method: string, path: string, body?: unknown): Promise<ScheduleOutcome> {
  try {
    return { kind: "ok", schedule: toSchedule(await request(method, path, body)) };
  } catch (e) {
    if (e instanceof AdminHttpError && e.status === 409) {
      const b = obj(e.body);
      return { kind: "stale", current: b.current ? toSchedule(b.current) : null };
    }
    if (e instanceof AdminHttpError && e.status === 422) {
      const detail = obj(e.body).detail;
      return { kind: "invalid", detail: typeof detail === "string" ? detail : "Некорректное расписание" };
    }
    throw e;
  }
}

/** PUT /api/admin/collection/schedule/{chain} {enabled, slots, revision}. */
export function saveSchedule(
  chain: string,
  body: { enabled: boolean; slots: string[]; revision: number },
): Promise<ScheduleOutcome> {
  return scheduleCall("PUT", `/api/admin/collection/schedule/${encodeURIComponent(chain)}`, body);
}

/** DELETE /api/admin/collection/schedule/{chain}?revision=N: back to config.ini. */
export function resetSchedule(chain: string, revision: number): Promise<ScheduleOutcome> {
  return scheduleCall("DELETE", `/api/admin/collection/schedule/${encodeURIComponent(chain)}?revision=${revision}`);
}

// ---- "Настройки" (docs/API.md: /api/admin/settings) ------------------------------------------

export type SettingKey =
  | "ga4_id"
  | "clarity_id"
  | "yandex_metrika_id"
  | "google_verification_file"
  | "yandex_verification_file";

export interface SiteSetting {
  key: string;
  effective: string;
  configValue: string;
  overridden: boolean;
  updatedAt: string | null;
}

function toSetting(v: unknown): SiteSetting {
  const o = obj(v);
  return {
    key: typeof o.key === "string" ? o.key : "",
    effective: typeof o.effective === "string" ? o.effective : "",
    configValue: typeof o.config_value === "string" ? o.config_value : "",
    overridden: o.overridden === true,
    updatedAt: str(o.updated_at),
  };
}

/** Result of a settings write: saved, rejected by the server (422, with its hint) or control DB unavailable (503). */
export type SettingOutcome =
  | { kind: "ok"; item: SiteSetting }
  | { kind: "invalid"; detail: string }
  | { kind: "unavailable" };

async function settingCall(method: string, key: string, body?: unknown): Promise<SettingOutcome> {
  try {
    return { kind: "ok", item: toSetting(await request(method, `/api/admin/settings/${encodeURIComponent(key)}`, body)) };
  } catch (e) {
    if (e instanceof AdminHttpError && e.status === 422) {
      const detail = obj(e.body).detail;
      return { kind: "invalid", detail: typeof detail === "string" ? detail : "Некорректное значение" };
    }
    if (e instanceof AdminHttpError && e.status === 503) return { kind: "unavailable" };
    throw e;
  }
}

/** GET /api/admin/settings -> {items: [...]}. Throws AdminHttpError (503 = control DB unavailable). */
export async function getSettings(): Promise<SiteSetting[]> {
  const d = obj(await request("GET", "/api/admin/settings"));
  return arr(d.items).map(toSetting);
}

/** PUT /api/admin/settings/{key} {value}; an empty value = "off" override. */
export function saveSetting(key: string, value: string): Promise<SettingOutcome> {
  return settingCall("PUT", key, { value });
}

/** DELETE /api/admin/settings/{key}: back to config.ini. */
export function resetSetting(key: string): Promise<SettingOutcome> {
  return settingCall("DELETE", key);
}

/** POST /api/admin/collection/run/{chain} -> {request:{id, requested_at}, created}. */
export async function requestRun(chain: string): Promise<{ created: boolean; requestedAt: string | null }> {
  const d = obj(await request("POST", `/api/admin/collection/run/${encodeURIComponent(chain)}`));
  return { created: d.created === true, requestedAt: str(obj(d.request).requested_at) };
}
