import styles from "./ChainBadge.module.css";

/** Text badge for METRO (brochure-only source, not a ChainId). */
export function MetroBadge() {
  return <span className={`${styles.badge} ${styles.metro}`}>METRO</span>;
}
