import { describe, expect, it } from "vitest";
import { privyAdapter } from "../src/privy.js";

// Privy itself is a hosted service; what can be checked offline is how the adapter presents and guards it.
// The login window, cancel and reconnect paths were checked by hand against a real Privy app (PROGRESS.md).
describe("privyAdapter", () => {
  const adapter = () => privyAdapter({ appId: "test-app", chains: ["base-sepolia"], env: {} });

  it("lists one entry that opens Privy's own window, and nothing else (Privy owns browser wallets too)", () => {
    const a = adapter();
    expect(a.getSnapshot().wallets).toEqual([
      expect.objectContaining({ id: "privy", name: "Email or social", ecosystem: "evm", ownUi: true }),
    ]);
    expect(a.getSnapshot()).toMatchObject({ ecosystem: "evm", status: "disconnected", chain: { key: "base-sepolia" } });
    expect(typeof a.signTypedData).toBe("function");
    expect(a.Provider).toBeTypeOf("function");
  });

  it("says Privy isn't ready instead of hanging when its provider never mounted", async () => {
    const a = adapter();
    await expect(a.connect("privy")).rejects.toMatchObject({ code: "unavailable", message: expect.stringMatching(/Privy isn't ready/) });
    expect(a.getSnapshot().error?.code).toBe("unavailable");
  }, 10_000);

  it("names the entry as asked", () => {
    expect(privyAdapter({ appId: "x", chains: ["base-sepolia"], env: {}, label: "Sign in" }).getSnapshot().wallets[0]!.name).toBe(
      "Sign in",
    );
  });
});
