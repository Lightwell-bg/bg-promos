import { useMemo } from "react";
import { useConfig } from "../data/ConfigContext";
import { todaySofia } from "../domain/dates";
import type { AppConfig } from "../domain/types";
import { isSafeExternalUrl } from "../platform/openExternal";

export interface MetroBrochure {
  kind: string;
  url: string;
  validFrom: string | null;
  validTo: string | null;
}

export interface MetroBrochures {
  items: MetroBrochure[];
  /** Safe source link (e.g. katalozi.bg) or null. */
  sourceUrl: string | null;
  sourceName: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateOrNull(v: unknown): string | null {
  return typeof v === "string" && DATE_RE.test(v) ? v : null;
}

/** Pure parser: tolerates a missing/malformed block, drops expired items and unsafe urls. */
export function parseMetroBrochures(cfg: Pick<AppConfig, "extra_brochures"> | null | undefined, today: string): MetroBrochures {
  const empty: MetroBrochures = { items: [], sourceUrl: null, sourceName: "" };
  const group = cfg?.extra_brochures?.metro;
  if (!group || typeof group !== "object" || !Array.isArray(group.items)) return empty;
  const items: MetroBrochure[] = [];
  for (const raw of group.items) {
    if (!raw || typeof raw !== "object") continue;
    if (!isSafeExternalUrl(raw.url)) continue;
    const validTo = dateOrNull(raw.valid_to);
    if (validTo && validTo < today) continue;
    items.push({
      kind: typeof raw.kind === "string" ? raw.kind : "",
      url: raw.url,
      validFrom: dateOrNull(raw.valid_from),
      validTo,
    });
  }
  return {
    items,
    sourceUrl: isSafeExternalUrl(group.source_url) ? group.source_url : null,
    sourceName: typeof group.source === "string" ? group.source : "",
  };
}

/** Current METRO brochures from /api/v1/config (METRO is brochure-only, not a chain). */
export function useMetroBrochures(): MetroBrochures {
  const cfg = useConfig();
  // `today` is a cheap string recomputed on each render so items expire after Sofia midnight
  const today = todaySofia();
  return useMemo(() => parseMetroBrochures(cfg, today), [cfg, today]);
}
