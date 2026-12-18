import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { parseMetroBrochures } from "../hooks/useMetroBrochures";
import { renderWithCart } from "../test/cartHarness";
import type { AppConfig } from "../domain/types";
import pages from "../seo/pages.json";
import { Brochures } from "./Brochures";
import { Home } from "./Home";

const TODAY = "2026-12-18";
const item = (over: Record<string, unknown> = {}) => ({
  kind: "hrani",
  url: "https://katalozi.bg/a.pdf",
  valid_from: "2026-12-17",
  valid_to: "2026-12-31",
  ...over,
});
const metroCfg = (items: unknown[]): Partial<AppConfig> => ({
  extra_brochures: {
    metro: { source: "katalozi.bg", source_url: "https://katalozi.bg/supermarketi/metro/", items: items as never },
  },
});

describe("parseMetroBrochures", () => {
  it("keeps current items and keeps order", () => {
    const r = parseMetroBrochures(metroCfg([item(), item({ kind: "tehnika", url: "https://x.bg/b.pdf" })]) as AppConfig, TODAY);
    expect(r.items.map((i) => i.kind)).toEqual(["hrani", "tehnika"]);
    expect(r.sourceUrl).toBe("https://katalozi.bg/supermarketi/metro/");
  });

  it("drops expired items and unsafe urls", () => {
    const r = parseMetroBrochures(
      metroCfg([item({ valid_to: "2026-12-17" }), item({ url: "javascript:alert(1)" }), item({ url: undefined }), null, item({ valid_to: TODAY })]) as AppConfig,
      TODAY,
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0].validTo).toBe(TODAY);
  });

  it("tolerates missing or malformed config", () => {
    expect(parseMetroBrochures({} as AppConfig, TODAY).items).toEqual([]);
    expect(parseMetroBrochures(null, TODAY).items).toEqual([]);
    expect(parseMetroBrochures({ extra_brochures: { metro: { items: "x" } } } as unknown as AppConfig, TODAY).items).toEqual([]);
    expect(parseMetroBrochures({ extra_brochures: { metro: {} } } as unknown as AppConfig, TODAY).items).toEqual([]);
  });

  it("keeps an item without dates", () => {
    const r = parseMetroBrochures(metroCfg([item({ valid_from: undefined, valid_to: undefined })]) as AppConfig, TODAY);
    expect(r.items).toHaveLength(1);
  });
});

describe("METRO on pages", () => {
  const future = metroCfg([item({ valid_to: "2099-12-31", valid_from: "2026-12-17" })]);

  it("Brochures renders the METRO block with a localized title and range", async () => {
    await renderWithCart(<Brochures />, { config: future });
    expect(await screen.findByTestId("metro-block")).toBeInTheDocument();
    expect(screen.getByText("Хранителни стоки")).toBeInTheDocument();
    expect(screen.getByText("17.12 – 31.12.2099")).toBeInTheDocument();
  });

  it("Brochures uses the generic label for an unknown kind", async () => {
    await renderWithCart(<Brochures />, { config: metroCfg([item({ kind: "weird", valid_to: "2099-12-31" })]) });
    const block = await screen.findByTestId("metro-block");
    expect(block).toHaveTextContent("Брошура");
  });

  it("Brochures hides the block when there are no items", async () => {
    await renderWithCart(<Brochures />, { config: metroCfg([]) });
    expect(screen.queryByTestId("metro-block")).toBeNull();
  });

  it("Brochures hides the block when extra_brochures is absent", async () => {
    await renderWithCart(<Brochures />, { config: {} });
    expect(screen.queryByTestId("metro-block")).toBeNull();
  });

  it("Home shows the METRO card only with items", async () => {
    const withItems = await renderWithCart(<Home />, { config: future });
    expect(await screen.findByTestId("home-metro-card")).toHaveAttribute("href", "/bg/brochures");
    withItems.unmount();
    await renderWithCart(<Home />, { config: {} });
    await screen.findByRole("link", { name: "BILLA" });
    expect(screen.queryByTestId("home-metro-card")).toBeNull();
  });

  it("Home renders the FAQ from seo/pages.json", async () => {
    await renderWithCart(<Home />, { config: {} });
    const faq = await screen.findByTestId("home-faq");
    expect(faq).toHaveTextContent(pages.bg.home.faqTitle);
    for (const f of pages.bg.home.faq) expect(faq).toHaveTextContent(f.q);
  });
});
