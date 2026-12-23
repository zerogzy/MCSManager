// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRandomId } from "../randId";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getRandomId", () => {
  it("returns a v4 UUID", () => {
    expect(getRandomId()).toMatch(UUID_V4);
  });

  // Browsers expose crypto.randomUUID only in secure contexts (HTTPS or localhost);
  // a panel opened over plain HTTP has crypto.getRandomValues but no randomUUID.
  it("still works where crypto.randomUUID is unavailable (plain HTTP)", () => {
    const realCrypto = globalThis.crypto;
    const getRandomValues = vi.fn((array: Uint8Array<ArrayBuffer>) => realCrypto.getRandomValues(array));
    vi.stubGlobal("crypto", { getRandomValues });
    expect("randomUUID" in globalThis.crypto).toBe(false);

    const ids = new Set(Array.from({ length: 50 }, () => getRandomId()));

    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(UUID_V4);
    expect(getRandomValues).toHaveBeenCalled();
  });
});
