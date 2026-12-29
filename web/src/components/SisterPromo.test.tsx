import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDS, offerById, sampleCatalog } from "../__fixtures__";
import { addOffer, EMPTY_CART } from "../domain/cart";
import { LangProvider } from "../i18n/LangContext";
import { noopAnalytics, setAnalytics } from "../platform/analytics";
import { setExternalOpener, webOpener } from "../platform/openExternal";
import { Brochures } from "../pages/Brochures";
import { Cart } from "../pages/Cart";
import { Home } from "../pages/Home";
import { renderWithCart } from "../test/cartHarness";
import { SisterPromo, type PromoPlace } from "./SisterPromo";

const platform = vi.hoisted(() => ({ value: "web" as "web" | "miniapp" }));
vi.mock("../platform/insights", async (orig) => ({
  ...(await orig<typeof import("../platform/insights")>()),
  currentPlatform: () => platform.value,
}));

const open = vi.fn();
const track = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  platform.value = "web";
  open.mockClear();
  track.mockClear();
  setExternalOpener({ open });
  setAnalytics({ track });
});
afterEach(() => {
  setExternalOpener(webOpener);
  setAnalytics(noopAnalytics);
});

const renderPromo = (place: PromoPlace, lang: "bg" | "ru" = "ru") =>
  render(
    <LangProvider lang={lang}>
      <SisterPromo place={place} />
    </LangProvider>,
  );

describe("SisterPromo", () => {
  it.each([
    ["ru", "Наш проект", "Едете в Турцию за покупками?", "Открыть на сайте customs.bginfo.eu"],
    ["bg", "Наш проект", "Пътувате до Турция за покупки?", "Отворете на сайта customs.bginfo.eu"],
  ] as const)("shows the %s texts", (lang, label, title, site) => {
    renderPromo("home", lang);
    const aside = screen.getByRole("complementary", { name: label });
    expect(aside).toHaveTextContent(title);
    expect(aside).toHaveTextContent("BGINFO Customs");
    expect(screen.getByRole("link", { name: site })).toBeInTheDocument();
  });

  it.each(["home", "brochures", "cart"] as const)("builds the links for %s", (place) => {
    renderPromo(place);
    const [bot, site] = screen.getAllByRole("link");
    expect(bot).toHaveAttribute("href", `https://t.me/bgcustomsbot?startapp=bgpromos_${place}`);
    expect(site).toHaveAttribute(
      "href",
      `https://customs.bginfo.eu/?utm_source=bgpromos&utm_medium=promo&utm_campaign=${place}`,
    );
    for (const a of [bot, site]) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("hides the site link inside the Mini App", () => {
    platform.value = "miniapp";
    renderPromo("home");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link")).toHaveAttribute("href", "https://t.me/bgcustomsbot?startapp=bgpromos_home");
  });

  it("opens the link externally and tracks the click", async () => {
    renderPromo("cart");
    const [bot, site] = screen.getAllByRole("link");
    await userEvent.click(bot);
    expect(open).toHaveBeenLastCalledWith("https://t.me/bgcustomsbot?startapp=bgpromos_cart");
    expect(track).toHaveBeenLastCalledWith("promo_click", { project: "customs", place: "cart", target: "bot" });
    await userEvent.click(site);
    expect(open).toHaveBeenLastCalledWith(
      "https://customs.bginfo.eu/?utm_source=bgpromos&utm_medium=promo&utm_campaign=cart",
    );
    expect(track).toHaveBeenLastCalledWith("promo_click", { project: "customs", place: "cart", target: "site" });
  });
});

describe("SisterPromo on pages", () => {
  const botHref = (place: PromoPlace) => `https://t.me/bgcustomsbot?startapp=bgpromos_${place}`;
  const promoLink = async () => (await screen.findByTestId("promo-customs")).querySelector("a");

  it("is on Home", async () => {
    await renderWithCart(<Home />);
    expect(await promoLink()).toHaveAttribute("href", botHref("home"));
  });

  it("is on Brochures", async () => {
    await renderWithCart(<Brochures />);
    expect(await promoLink()).toHaveAttribute("href", botHref("brochures"));
  });

  it("is on a non-empty Cart", async () => {
    const offer = offerById(sampleCatalog(), IDS.lidlPromo);
    await renderWithCart(<Cart />, { cart: addOffer(EMPTY_CART, offer, new Date("2026-10-17T08:00:00Z"), 1) });
    expect(await promoLink()).toHaveAttribute("href", botHref("cart"));
  });

  it("is not on an empty Cart", async () => {
    await renderWithCart(<Cart />);
    await screen.findByText("Количката е празна");
    expect(screen.queryByTestId("promo-customs")).toBeNull();
  });
});
