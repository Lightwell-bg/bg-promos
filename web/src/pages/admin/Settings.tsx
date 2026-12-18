import { useCallback, useEffect, useState } from "react";
import {
  AdminAuthError,
  AdminHttpError,
  getSettings,
  resetSetting,
  saveSetting,
  type SettingOutcome,
  type SiteSetting,
} from "../../data/adminApi";
import styles from "../Admin.module.css";
import { fmtSofia } from "./adminUtils";

/** "Настройки" tab: analytics IDs and search-engine verification files, overriding config.ini [web]. */

const SITE_URL = "https://promos.centerai.eu/";

interface FieldDef {
  key: string;
  label: string;
  group: "analytics" | "verification";
  pattern: RegExp;
  /** Text shown for an invalid value (instant client-side feedback; the server stays authoritative). */
  formatHint: string;
  example: string;
  hint: string;
  /** Verification fields hold a file name served at the site root. */
  file?: boolean;
}

export const FIELDS: FieldDef[] = [
  {
    key: "ga4_id",
    label: "Google Analytics 4 — ID потока",
    group: "analytics",
    pattern: /^G-[A-Z0-9]{4,20}$/,
    formatHint: "Формат: G- и заглавные буквы/цифры",
    example: "G-ABCD123456",
    hint: "Где взять: analytics.google.com → Администратор → Потоки данных → ваш поток → «Идентификатор потока» (начинается с G-).",
  },
  {
    key: "clarity_id",
    label: "Microsoft Clarity — Project ID",
    group: "analytics",
    pattern: /^[a-z0-9]{6,20}$/,
    formatHint: "Формат: 6–20 строчных латинских букв и цифр",
    example: "abc123xyz9",
    hint: "Где взять: clarity.microsoft.com → ваш проект → Settings → Overview → Project ID.",
  },
  {
    key: "yandex_metrika_id",
    label: "Яндекс Метрика — номер счётчика",
    group: "analytics",
    pattern: /^[0-9]{4,12}$/,
    formatHint: "Формат: только цифры (4–12)",
    example: "12345678",
    hint: "Где взять: metrika.yandex.ru → ваш счётчик → номер счётчика из цифр.",
  },
  {
    key: "google_verification_file",
    label: "Google Search Console — HTML-файл",
    group: "verification",
    pattern: /^google[0-9a-f]{8,40}\.html$/,
    formatHint: "Формат: google + шестнадцатеричные символы + .html",
    example: "google1234abcd5678ef90.html",
    hint: "Где взять: search.google.com/search-console → «Добавить ресурс» → «Ресурс с префиксом в URL» https://promos.centerai.eu/ → способ «HTML-файл». Вставьте имя скачанного файла (можно целую ссылку).",
    file: true,
  },
  {
    key: "yandex_verification_file",
    label: "Яндекс Вебмастер — HTML-файл",
    group: "verification",
    pattern: /^yandex_[0-9a-f]{8,40}\.html$/,
    formatHint: "Формат: yandex_ + шестнадцатеричные символы + .html",
    example: "yandex_1234abcd5678ef90.html",
    hint: "Где взять: webmaster.yandex.ru → «Добавить сайт» → способ «HTML-файл». Вставьте имя файла вида yandex_1234abcd.html (можно целую ссылку).",
    file: true,
  },
];

/** Trims the input; for file fields a pasted URL becomes its last path segment. */
export function normalizeValue(raw: string, file: boolean): string {
  let v = raw.trim();
  if (file && v.includes("/")) {
    v = v.split(/[?#]/)[0];
    v = v.split("/").filter(Boolean).pop() ?? "";
  }
  return v.trim();
}

/** Client-side check of a normalized value; empty is allowed ("off"). Returns an error text or null. */
export function validateSetting(f: Pick<FieldDef, "pattern" | "formatHint" | "example">, value: string): string | null {
  if (value === "") return null;
  return f.pattern.test(value) ? null : `${f.formatHint}. Пример: ${f.example}`;
}

const UNAVAILABLE_MSG = "База управления недоступна — настройки сейчас нельзя изменить";

type Msg = { kind: "error" | "info"; text: string } | null;

function SettingField({
  def,
  item,
  onChanged,
  onAuthLost,
}: {
  def: FieldDef;
  item: SiteSetting;
  onChanged: (item: SiteSetting) => void;
  onAuthLost: () => void;
}) {
  const [draft, setDraft] = useState(item.effective);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const value = normalizeValue(draft, def.file === true);
  const error = validateSetting(def, value);

  async function run(call: () => Promise<SettingOutcome>, okText: string) {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await call();
      if (res.kind === "ok") {
        onChanged(res.item);
        setDraft(res.item.effective);
        setMsg({ kind: "info", text: okText });
      } else if (res.kind === "invalid") {
        setMsg({ kind: "error", text: res.detail });
      } else {
        setMsg({ kind: "error", text: UNAVAILABLE_MSG });
      }
    } catch (e) {
      if (e instanceof AdminAuthError) onAuthLost();
      else setMsg({ kind: "error", text: "Не удалось сохранить. Проверьте соединение." });
    } finally {
      setBusy(false);
    }
  }

  function save(next: string) {
    const err = validateSetting(def, next);
    if (err) {
      setMsg({ kind: "error", text: err });
      return;
    }
    void run(() => saveSetting(def.key, next), next ? "Сохранено" : "Отключено");
  }

  const publicName = def.file && item.effective ? item.effective : "";
  const inputId = `setting-${def.key}`;
  return (
    <fieldset className={styles.schedule} disabled={busy}>
      <legend>{def.label}</legend>
      <input
        id={inputId}
        aria-label={`Значение: ${def.label}`}
        type="text"
        value={draft}
        placeholder={def.example}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => setDraft(normalizeValue(draft, def.file === true))}
      />
      <p className={styles.note}>{def.hint}</p>
      <p className={styles.note}>
        {item.overridden ? `изменено в админке ${fmtSofia(item.updatedAt)}` : "из config.ini"}
        {item.overridden && item.configValue ? ` · в config.ini: ${item.configValue}` : ""}
      </p>
      {def.file && (
        <p className={styles.note}>
          {publicName ? (
            <>
              Ссылка для проверки: {SITE_URL}
              {publicName}{" "}
              <a href={`${SITE_URL}${encodeURIComponent(publicName)}`} target="_blank" rel="noopener noreferrer">
                Открыть
              </a>
            </>
          ) : (
            "Файл не задан — по ссылке ничего не отдаётся."
          )}
        </p>
      )}
      {(error || msg) && (
        <p role={msg?.kind === "info" && !error ? "status" : "alert"} className={msg?.kind === "info" && !error ? styles.note : styles.error}>
          {error ?? msg?.text}
        </p>
      )}
      <div className={styles.actionsRow}>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => save(value)}>
          Сохранить
        </button>
        <button type="button" className={styles.chip} disabled={busy} onClick={() => save("")}>
          Отключить
        </button>
        {item.overridden && (
          <button
            type="button"
            className={styles.chip}
            disabled={busy}
            onClick={() => void run(() => resetSetting(def.key), "Сброшено к config.ini")}
          >
            Сбросить к config.ini
          </button>
        )}
      </div>
    </fieldset>
  );
}

export function Settings({ onAuthLost }: { onAuthLost: () => void }) {
  const [items, setItems] = useState<SiteSetting[] | null>(null);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    try {
      setItems(await getSettings());
      setLoadError("");
    } catch (e) {
      if (e instanceof AdminAuthError) onAuthLost();
      else if (e instanceof AdminHttpError && e.status === 503) setLoadError(UNAVAILABLE_MSG);
      else setLoadError("Не удалось загрузить настройки");
    }
  }, [onAuthLost]);

  useEffect(() => {
    void load();
  }, [load]);

  const replace = (it: SiteSetting) => setItems((cur) => (cur ? cur.map((x) => (x.key === it.key ? it : x)) : cur));

  const group = (id: FieldDef["group"], title: string) => (
    <section className={styles.panel} aria-label={title}>
      <h2>{title}</h2>
      {FIELDS.filter((f) => f.group === id).map((def) => {
        const item = items?.find((x) => x.key === def.key);
        return item ? (
          <SettingField
            key={def.key}
            def={def}
            item={item}
            onChanged={replace}
            onAuthLost={onAuthLost}
          />
        ) : null;
      })}
    </section>
  );

  return (
    <>
      {loadError && (
        <p role="alert" className={styles.error}>
          {loadError}
        </p>
      )}
      {items === null && !loadError && <p role="status">Загрузка…</p>}
      {items && (
        <>
          {group("analytics", "Аналитика")}
          <p className={styles.note}>
            Изменения применяются для новых посетителей примерно через 30 секунд. Сервисы по-прежнему запускаются только после согласия
            посетителя на аналитику.
          </p>
          {group("verification", "Подтверждение сайта")}
        </>
      )}
    </>
  );
}
