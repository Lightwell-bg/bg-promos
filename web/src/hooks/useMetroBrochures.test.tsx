import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../domain/types";
import { useMetroBrochures } from "./useMetroBrochures";

// One stable config object: the hook must still react to the Sofia day changing.
const cfg = {
  extra_brochures: {
    metro: {
      source: "katalozi.bg",
      source_url: "https://katalozi.bg/supermarketi/metro/",
      items: [{ kind: "hrani", url: "https://katalozi.bg/a.pdf", valid_from: "2026-12-10", valid_to: "2026-12-18" }],
    },
  },
} as unknown as AppConfig;

vi.mock("../data/ConfigContext", () => ({ useConfig: () => cfg }));

describe("useMetroBrochures", () => {
  afterEach(() => vi.useRealTimers());

  it("drops an item after Sofia midnight with the same config object", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z")); // 14:00 in Sofia, valid_to is today
    const { result, rerender } = renderHook(() => useMetroBrochures());
    expect(result.current.items).toHaveLength(1);
    vi.setSystemTime(new Date("2026-12-18T22:30:00Z")); // 00:30 on 19.12 in Sofia
    rerender();
    expect(result.current.items).toHaveLength(0);
  });
});
