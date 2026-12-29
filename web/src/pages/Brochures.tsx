import { ChainBadge } from "../components/ChainBadge";
import { MetroBadge } from "../components/MetroBadge";
import { SisterPromo } from "../components/SisterPromo";
import { formatDayMonth } from "../domain/dates";
import { useMetroBrochures } from "../hooks/useMetroBrochures";
import { ExternalIcon } from "../components/Icons";
import { CHAIN_NAMES } from "../domain/types";
import { useBrochureLinks } from "../hooks/useBrochureLinks";
import { useT } from "../i18n/LangContext";
import { track } from "../platform/analytics";
import { openExternal } from "../platform/openExternal";
import styles from "./Page.module.css";

const METRO_KINDS = new Set(["hrani", "nehranitelni", "komplekti", "koledni", "koleda", "hazdravici", "tehnika"]);

/** "2026-12-17","2026-12-31" -> "17.12 – 31.12.2026" */
export function formatBrochureRange(from: string | null, to: string | null): string {
  if (from && to) return `${formatDayMonth(from)} – ${formatDayMonth(to)}.${to.slice(0, 4)}`;
  if (to) return `${formatDayMonth(to)}.${to.slice(0, 4)}`;
  if (from) return `${formatDayMonth(from)}.${from.slice(0, 4)}`;
  return "";
}

export function Brochures() {
  const t = useT();
  const links = useBrochureLinks();
  const metro = useMetroBrochures();
  return (
    <div>
      <h1 className={styles.title}>{t("brochures.title")}</h1>
      <div className={styles.stack}>
        {links.map((b) => (
          <a
            key={b.chain}
            href={b.url}
            className={styles.linkCard}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              track("brochure_click", { chain: b.chain });
              openExternal(b.url);
            }}
          >
            <span>
              <ChainBadge chain={b.chain} />
              <span className={styles.linkCardTitle}> {t("brochures.open")}</span>
              <br />
              <span className={styles.linkCardDesc}>{t("brochures.desc", { chain: CHAIN_NAMES[b.chain] })}</span>
            </span>
            <ExternalIcon />
          </a>
        ))}
      </div>
      {metro.items.length > 0 && (
        <section data-testid="metro-block">
          <h2 className={styles.sectionTitle}>
            <MetroBadge /> {t("brochures.metro.title")}
          </h2>
          <div className={styles.stack}>
            {metro.items.map((b) => (
              <a
                key={b.url}
                href={b.url}
                className={styles.linkCard}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  track("brochure_click", { chain: "metro", kind: b.kind });
                  openExternal(b.url);
                }}
              >
                <span>
                  <span className={styles.linkCardTitle}>
                    {t(METRO_KINDS.has(b.kind) ? `brochures.metro.kind.${b.kind}` : "brochures.metro.kind.other")}
                  </span>
                  <br />
                  <span className={styles.linkCardDesc}>{formatBrochureRange(b.validFrom, b.validTo)}</span>
                </span>
                <ExternalIcon />
              </a>
            ))}
          </div>
          <p className={styles.linkCardDesc}>
            {t("brochures.metro.note")}{" "}
            {metro.sourceUrl && (
              <a
                href={metro.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  if (metro.sourceUrl) openExternal(metro.sourceUrl);
                }}
              >
                {t("brochures.metro.source", { source: metro.sourceName || "katalozi.bg" })}
              </a>
            )}
          </p>
        </section>
      )}
      <div className={styles.section}>
        <SisterPromo place="brochures" />
      </div>
    </div>
  );
}
