/**
 * Yandex Metrica (visit statistics). Loaded once, only after the analytics consent and only when
 * the server configured a numeric counter id. Session replay (webvisor) is always off; only the
 * path of the page (no query string, no title) is reported on SPA route changes.
 */

type YmFn = ((...args: unknown[]) => void) & { a?: unknown[]; l?: number };

const COUNTER_ID = /^\d{1,20}$/;

let loadedId: string | null = null;
/** Set by stopYandexMetrika(): this page load must never (re)start the counter; a reload resets it. */
let stopped = false;

function api(): YmFn | undefined {
  return (window as unknown as { ym?: YmFn }).ym;
}

function call(...args: unknown[]): void {
  try {
    api()?.(...args);
  } catch {
    /* never break the app */
  }
}

/** True when the Metrica tag was injected in this page load. */
export function yandexMetrikaLoaded(): boolean {
  return loadedId !== null;
}

/**
 * Injects https://mc.yandex.ru/metrika/tag.js once per page load (SPA navigation never re-inits it).
 * Returns false when the id is invalid or the counter was stopped. Call only after consent.
 */
export function loadYandexMetrika(id: string, doc: Document = document): boolean {
  if (!COUNTER_ID.test(id) || stopped) return false;
  if (loadedId !== null) return true;
  loadedId = id;
  const w = window as unknown as { ym?: YmFn };
  if (!w.ym) {
    // The real tag replays this queue (the standard Metrica stub keeps `arguments` objects in ym.a).
    const stub = function (this: unknown) {
      // eslint-disable-next-line prefer-rest-params
      (stub.a = stub.a || []).push(arguments);
    } as YmFn;
    stub.l = Date.now();
    w.ym = stub;
  }
  const s = doc.createElement("script");
  s.async = true;
  s.src = "https://mc.yandex.ru/metrika/tag.js";
  doc.head.appendChild(s);
  // defer: no automatic first hit; every page view is sent by yandexMetrikaHit().
  // trackLinks is off: it would send full external URLs including query strings.
  call(Number(id), "init", { clickmap: true, trackLinks: false, accurateTrackBounce: true, webvisor: false, defer: true });
  return true;
}

/** Referrer reduced to origin + pathname (no query string, no hash); "" when absent or invalid. */
export function sanitizeReferrer(ref: string): string {
  if (!ref) return "";
  try {
    const u = new URL(ref);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.origin}${u.pathname}`;
  } catch {
    return "";
  }
}

/** SPA page view: path only (query string and hash may hold the search text). No-op until loaded. */
export function yandexMetrikaHit(path: string, referrer: string = document.referrer): void {
  if (loadedId === null || stopped) return;
  const clean = path.split(/[?#]/)[0];
  call(Number(loadedId), "hit", `${window.location.origin}${clean}`, {
    title: "BG Promos",
    referer: sanitizeReferrer(referrer),
  });
}

/** Deletes _ym_* cookies on the host and its parent domains. */
function deleteMetrikaCookies(doc: Document = document, hostname: string = location.hostname): void {
  const names = doc.cookie
    .split(";")
    .map((c) => c.split("=")[0].trim())
    .filter((n) => n.startsWith("_ym_"));
  const parts = hostname.split(".");
  const domains: (string | null)[] = [null, hostname];
  for (let i = 1; i < parts.length - 1; i++) domains.push("." + parts.slice(i).join("."));
  for (const name of names) {
    for (const d of domains) {
      doc.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? `; domain=${d}` : ""}`;
    }
  }
}

/**
 * Consent withdrawn (or /admin entered): blocks any later hit or init in this page and removes the
 * _ym_* cookies. The tag cannot be unloaded, so the caller follows up with a hard reload.
 * Returns true when the tag had been loaded in this page.
 */
export function stopYandexMetrika(): boolean {
  if (loadedId === null) return false;
  stopped = true;
  try {
    deleteMetrikaCookies();
  } catch {
    /* ignore */
  }
  return true;
}

/** Test helper. */
export function resetYandexMetrikaForTests(): void {
  loadedId = null;
  stopped = false;
  delete (window as unknown as { ym?: YmFn }).ym;
}
