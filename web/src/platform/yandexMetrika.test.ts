import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadYandexMetrika,
  resetYandexMetrikaForTests,
  stopYandexMetrika,
  yandexMetrikaHit,
  yandexMetrikaLoaded,
} from "./yandexMetrika";

const queue = () =>
  (((window as unknown as { ym?: { a?: ArrayLike<unknown>[] } }).ym?.a ?? []) as ArrayLike<unknown>[]).map((a) =>
    Array.from(a),
  );
const scripts = () => document.querySelectorAll('script[src*="mc.yandex.ru"]');

beforeEach(() => {
  document.head.innerHTML = "";
  resetYandexMetrikaForTests();
});
afterEach(() => resetYandexMetrikaForTests());

describe("yandex metrika", () => {
  it("does nothing until loaded: no script, hits are no-ops", () => {
    yandexMetrikaHit("/bg");
    expect(scripts()).toHaveLength(0);
    expect(queue()).toHaveLength(0);
    expect(yandexMetrikaLoaded()).toBe(false);
  });

  it("rejects a malformed or empty counter id", () => {
    expect(loadYandexMetrika('1"><script>')).toBe(false);
    expect(loadYandexMetrika("abc")).toBe(false);
    expect(loadYandexMetrika("")).toBe(false);
    expect(scripts()).toHaveLength(0);
  });

  it("loads the tag once and inits with webvisor off and deferred first hit", () => {
    expect(loadYandexMetrika("12345678")).toBe(true);
    expect(loadYandexMetrika("12345678")).toBe(true);
    expect(scripts()).toHaveLength(1);
    expect((scripts()[0] as HTMLScriptElement).src).toBe("https://mc.yandex.ru/metrika/tag.js");
    const inits = queue().filter((a) => a[1] === "init");
    expect(inits).toHaveLength(1);
    expect(inits[0][0]).toBe(12345678);
    expect(inits[0][2]).toEqual({
      clickmap: true,
      trackLinks: false,
      accurateTrackBounce: true,
      webvisor: false,
      defer: true,
    });
  });

  it("sends a hit with the path only (no query string or hash)", () => {
    loadYandexMetrika("12345678");
    yandexMetrikaHit("/bg/search?q=milk#x");
    const hits = queue().filter((a) => a[1] === "hit");
    expect(hits).toHaveLength(1);
    expect(hits[0][0]).toBe(12345678);
    expect(hits[0][2]).toBe(`${window.location.origin}/bg/search`);
  });

  it("sanitizes the referrer to origin + pathname", () => {
    loadYandexMetrika("12345678");
    yandexMetrikaHit("/bg", "https://example.com/a/b?q=secret#frag");
    yandexMetrikaHit("/bg", "");
    yandexMetrikaHit("/bg", "not a url");
    const hits = queue().filter((a) => a[1] === "hit");
    expect((hits[0][3] as { referer: string }).referer).toBe("https://example.com/a/b");
    expect((hits[1][3] as { referer: string }).referer).toBe("");
    expect((hits[2][3] as { referer: string }).referer).toBe("");
  });

  it("after stop: no more hits and the tag cannot be re-initialised in this page", () => {
    expect(stopYandexMetrika()).toBe(false); // never started
    loadYandexMetrika("12345678");
    expect(stopYandexMetrika()).toBe(true);
    yandexMetrikaHit("/bg");
    expect(queue().filter((a) => a[1] === "hit")).toHaveLength(0);
    expect(loadYandexMetrika("12345678")).toBe(false);
  });
});
