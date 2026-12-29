import type { MouseEvent } from "react";
import logo from "../assets/bginfo-customs.webp";
import { useT } from "../i18n/LangContext";
import { track } from "../platform/analytics";
import { currentPlatform } from "../platform/insights";
import { openExternal } from "../platform/openExternal";
import { ExternalIcon } from "./Icons";
import styles from "./SisterPromo.module.css";

/** The owner's sister project "BGINFO Customs": change the links here, the texts in i18n. */
export const CUSTOMS_BOT_USERNAME = "bgcustomsbot";
export const CUSTOMS_SITE_URL = "https://customs.bginfo.eu";

export type PromoPlace = "home" | "brochures" | "cart";

/** Static cross-promo insert for BGINFO Customs. Only the placement label is passed along. */
export function SisterPromo({ place }: { place: PromoPlace }) {
  const t = useT();
  const botUrl = `https://t.me/${CUSTOMS_BOT_USERNAME}?startapp=bgpromos_${place}`;
  const siteUrl = `${CUSTOMS_SITE_URL}/?utm_source=bgpromos&utm_medium=promo&utm_campaign=${place}`;

  function open(e: MouseEvent, url: string, target: "bot" | "site") {
    e.preventDefault();
    track("promo_click", { project: "customs", place, target });
    openExternal(url);
  }

  return (
    <aside aria-label={t("promo.customs.label")} data-testid="promo-customs">
      <a
        href={botUrl}
        className={styles.card}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => open(e, botUrl, "bot")}
      >
        <img src={logo} alt="" width={56} height={56} loading="lazy" className={styles.logo} />
        <span className={styles.body}>
          <span className={styles.label}>{t("promo.customs.label")}</span>
          <span className={styles.title}>{t("promo.customs.title")}</span>
          <span className={styles.desc}>{t("promo.customs.desc")}</span>
        </span>
        <ExternalIcon />
      </a>
      {/* Inside the Telegram Mini App the bot link is enough. */}
      {currentPlatform() !== "miniapp" && (
        <a
          href={siteUrl}
          className={styles.site}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => open(e, siteUrl, "site")}
        >
          {t("promo.customs.site")}
        </a>
      )}
    </aside>
  );
}
