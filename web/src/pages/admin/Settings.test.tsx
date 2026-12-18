import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../../i18n/LangContext";
import { Settings, normalizeValue } from "./Settings";

interface Req {
  method: string;
  url: string;
  body?: unknown;
}

type Item = { key: string; effective: string; config_value: string; overridden: boolean; updated_at: string | null };

let reqs: Req[] = [];
let items: Item[];
let getStatus = 200;
let writeStatus = 200;

function json(status: number, body: unknown = {}): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function baseItems(): Item[] {
  return [
    { key: "ga4_id", effective: "G-ABCD1234", config_value: "G-ABCD1234", overridden: false, updated_at: null },
    { key: "clarity_id", effective: "", config_value: "abc123xyz9", overridden: true, updated_at: "2026-12-18T10:00:00+00:00" },
    { key: "yandex_metrika_id", effective: "", config_value: "", overridden: false, updated_at: null },
    { key: "google_verification_file", effective: "google1234abcd5678.html", config_value: "", overridden: true, updated_at: "2026-12-18T10:00:00+00:00" },
    { key: "yandex_verification_file", effective: "", config_value: "", overridden: false, updated_at: null },
  ];
}

beforeEach(() => {
  reqs = [];
  items = baseItems();
  getStatus = 200;
  writeStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      reqs.push({ method, url, body });
      if (method === "GET") return getStatus === 200 ? json(200, { items }) : json(getStatus, { detail: "x" });
      const key = decodeURIComponent(url.split("/").pop()!);
      if (writeStatus === 422) return json(422, { detail: `invalid ${key}: use G-XXXX` });
      if (writeStatus === 503) return json(503, { detail: "control db unavailable" });
      const cur = items.find((i) => i.key === key)!;
      if (method === "PUT") {
        return json(200, { ...cur, effective: body.value, overridden: true, updated_at: "2026-12-18T12:00:00+00:00" });
      }
      return json(200, { ...cur, effective: cur.config_value, overridden: false, updated_at: null });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSettings() {
  const onAuthLost = vi.fn();
  render(
    <LangProvider lang="ru">
      <Settings onAuthLost={onAuthLost} />
    </LangProvider>,
  );
  await screen.findByRole("group", { name: "Google Analytics 4 — ID потока" });
  return { onAuthLost };
}

const group = (name: string) => screen.getByRole("group", { name });
const input = (name: string) => screen.getByLabelText(`Значение: ${name}`);

describe("Settings tab", () => {
  it("renders items with badges and the verification link", async () => {
    await renderSettings();
    expect(input("Google Analytics 4 — ID потока")).toHaveValue("G-ABCD1234");
    expect(within(group("Google Analytics 4 — ID потока")).getByText("из config.ini")).toBeInTheDocument();
    const clarity = group("Microsoft Clarity — Project ID");
    expect(within(clarity).getByText(/изменено в админке 18\.12\.2026/)).toBeInTheDocument();
    expect(within(clarity).getByRole("button", { name: "Сбросить к config.ini" })).toBeInTheDocument();
    const ga = group("Google Analytics 4 — ID потока");
    expect(within(ga).queryByRole("button", { name: "Сбросить к config.ini" })).not.toBeInTheDocument();
    const google = group("Google Search Console — HTML-файл");
    expect(within(google).getByText(/https:\/\/promos\.centerai\.eu\/google1234abcd5678\.html/)).toBeInTheDocument();
    expect(within(google).getByRole("link", { name: "Открыть" })).toHaveAttribute(
      "href",
      "https://promos.centerai.eu/google1234abcd5678.html",
    );
  });

  it("blocks saving an invalid value on the client", async () => {
    await renderSettings();
    const field = input("Google Analytics 4 — ID потока");
    await userEvent.clear(field);
    await userEvent.type(field, "UA-1");
    await userEvent.click(within(group("Google Analytics 4 — ID потока")).getByRole("button", { name: "Сохранить" }));
    expect(within(group("Google Analytics 4 — ID потока")).getByRole("alert")).toHaveTextContent(/Формат: G-/);
    expect(reqs.some((r) => r.method === "PUT")).toBe(false);
  });

  it("saves via PUT and updates the badge", async () => {
    await renderSettings();
    const g = group("Яндекс Метрика — номер счётчика");
    await userEvent.type(input("Яндекс Метрика — номер счётчика"), "12345678");
    await userEvent.click(within(g).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(within(g).getByText(/изменено в админке 18\.12\.2026/)).toBeInTheDocument());
    const put = reqs.find((r) => r.method === "PUT")!;
    expect(put.url).toBe("/api/admin/settings/yandex_metrika_id");
    expect(put.body).toEqual({ value: "12345678" });
    expect(within(g).getByRole("button", { name: "Сбросить к config.ini" })).toBeInTheDocument();
  });

  it("'Отключить' saves an empty value", async () => {
    await renderSettings();
    await userEvent.click(within(group("Google Analytics 4 — ID потока")).getByRole("button", { name: "Отключить" }));
    await waitFor(() => expect(reqs.some((r) => r.method === "PUT")).toBe(true));
    expect(reqs.find((r) => r.method === "PUT")!.body).toEqual({ value: "" });
  });

  it("reset calls DELETE and shows the config.ini badge", async () => {
    await renderSettings();
    const g = group("Microsoft Clarity — Project ID");
    await userEvent.click(within(g).getByRole("button", { name: "Сбросить к config.ini" }));
    await waitFor(() => expect(within(g).getByText("из config.ini")).toBeInTheDocument());
    const del = reqs.find((r) => r.method === "DELETE")!;
    expect(del.url).toBe("/api/admin/settings/clarity_id");
    expect(input("Microsoft Clarity — Project ID")).toHaveValue("abc123xyz9");
  });

  it("shows the 422 detail from the server", async () => {
    writeStatus = 422;
    await renderSettings();
    await userEvent.click(within(group("Google Analytics 4 — ID потока")).getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("invalid ga4_id: use G-XXXX")).toBeInTheDocument();
  });

  it("shows a message when the control DB is unavailable on save", async () => {
    writeStatus = 503;
    await renderSettings();
    await userEvent.click(within(group("Google Analytics 4 — ID потока")).getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText(/База управления недоступна/)).toBeInTheDocument();
  });

  it("shows a message when loading fails with 503", async () => {
    getStatus = 503;
    render(
      <LangProvider lang="ru">
        <Settings onAuthLost={() => undefined} />
      </LangProvider>,
    );
    expect(await screen.findByText(/База управления недоступна/)).toBeInTheDocument();
  });

  it("normalizes a pasted URL or a name with spaces before saving", async () => {
    await renderSettings();
    const g = group("Яндекс Вебмастер — HTML-файл");
    await userEvent.type(input("Яндекс Вебмастер — HTML-файл"), "  https://promos.centerai.eu/yandex_1234abcd5678.html?x=1  ");
    await userEvent.click(within(g).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(reqs.some((r) => r.method === "PUT")).toBe(true));
    expect(reqs.find((r) => r.method === "PUT")!.body).toEqual({ value: "yandex_1234abcd5678.html" });
  });

  it("normalizeValue trims and takes the last path segment only for file fields", () => {
    expect(normalizeValue("  google1234abcd5678.html ", true)).toBe("google1234abcd5678.html");
    expect(normalizeValue("https://promos.centerai.eu/google1234abcd5678.html", true)).toBe("google1234abcd5678.html");
    expect(normalizeValue("  G-ABCD1234 ", false)).toBe("G-ABCD1234");
  });
});
