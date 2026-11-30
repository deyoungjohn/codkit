/**
 * Email, social and passkey login with an embedded wallet (Privy), behind the same `useWallet("evm")`.
 * Import from `@codkit/wallet/privy`; needs `@privy-io/react-auth` and `@privy-io/wagmi` next to wagmi.
 *
 * People without a wallet log in with email or Google and get a self-custodial embedded wallet; people with a
 * wallet keep using it. Either way the rest of the app sees an ordinary EVM wallet: `signMessage`,
 * `signTypedData`, `sendTransaction`, the ui components, x402 payments.
 *
 * Privy is a hosted service: create an app at dashboard.privy.io (free tier), one per project, and add your
 * domains to its allowed origins. Pass the app ID; it's public (`NEXT_PUBLIC_PRIVY_APP_ID`).
 */
import { PrivyProvider, type PrivyProviderProps, useLogin, useLogout, usePrivy, useWallets } from "@privy-io/react-auth";
import { createConfig as privyCreateConfig, WagmiProvider as PrivyWagmiProvider } from "@privy-io/wagmi";
import type { ReactNode } from "react";
import { getConnection, watchConnection } from "wagmi/actions";
import { WalletError } from "./errors.js";
import { type EvmAdapter, type EvmAdapterExtension, type EvmAdapterOptions, evmAdapter } from "./evm.js";

type PrivyConfig = NonNullable<PrivyProviderProps["config"]>;
type LoginMethod = NonNullable<PrivyConfig["loginMethods"]>[number];

export interface PrivyAdapterOptions extends EvmAdapterOptions {
  /** Your Privy app ID (public). One app per project: it holds that project's users and embedded wallets. */
  appId: string;
  /** Optional Privy app client ID, for per-environment settings. */
  clientId?: string;
  /** Default `["email", "google", "wallet"]`. */
  loginMethods?: LoginMethod[];
  /** Name of the entry in the wallet list. Default "Email or social". */
  label?: string;
  /** Anything else Privy takes (appearance, legal links …), merged over codkit's defaults. */
  config?: PrivyConfig;
  /** How long to wait for the embedded wallet to appear after login. Default 30s. */
  walletTimeoutMs?: number;
}

/** A tiny bridge: Privy's login and logout are React hooks, and the adapter's actions run outside React. */
interface Bridge {
  ready: boolean;
  authenticated: boolean;
  login?: () => void;
  logout?: () => Promise<void>;
  /** Drop every wallet Privy holds a connection to (external ones too: Privy's sync would reconnect them). */
  dropWallets?: () => void;
  pending?: { resolve: () => void; reject: (e: unknown) => void };
}

const PRIVY_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAyNCAyNCcgZmlsbD0nbm9uZScgc3Ryb2tlPScjOTA5MDk2JyBzdHJva2Utd2lkdGg9JzEuNScgc3Ryb2tlLWxpbmVjYXA9J3JvdW5kJyBzdHJva2UtbGluZWpvaW49J3JvdW5kJz48cmVjdCB4PSczJyB5PSc1JyB3aWR0aD0nMTgnIGhlaWdodD0nMTQnIHJ4PScyLjUnLz48cGF0aCBkPSdtNCA3IDggNiA4LTYnLz48L3N2Zz4=";

export function privyAdapter(opts: PrivyAdapterOptions): EvmAdapter {
  const { appId, clientId, loginMethods = ["email", "google", "wallet"], label = "Email or social", walletTimeoutMs = 30_000 } = opts;
  const bridge: Bridge = { ready: false, authenticated: false };

  // biome-ignore lint/correctness/noComponentHookFactories: one per adapter, writing Privy's hooks into this adapter's bridge
  function Bridge() {
    const { ready, authenticated } = usePrivy();
    const { login } = useLogin({
      onComplete: () => bridge.pending?.resolve(),
      onError: (code) =>
        bridge.pending?.reject(
          code === "exited_auth_flow"
            ? new WalletError("rejected", "Login was cancelled.")
            : new WalletError("wallet", `Privy login failed (${code}).`),
        ),
    });
    const { logout } = useLogout();
    const { wallets } = useWallets();
    Object.assign(bridge, {
      ready,
      authenticated,
      login: () => login(),
      logout,
      dropWallets: () => {
        for (const w of wallets) if (w.walletClientType !== "privy") w.disconnect();
      },
    });
    return null;
  }

  const config: PrivyConfig = {
    loginMethods,
    embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
    ...opts.config,
  };
  // biome-ignore lint/correctness/noComponentHookFactories: created once per adapter, closing over its config
  const Outer = ({ children }: { children: ReactNode }) => (
    <PrivyProvider appId={appId} {...(clientId && { clientId })} config={config}>
      <Bridge />
      {children}
    </PrivyProvider>
  );

  const ext: EvmAdapterExtension = {
    createConfig: privyCreateConfig as unknown as EvmAdapterExtension["createConfig"],
    WagmiProvider: PrivyWagmiProvider as unknown as EvmAdapterExtension["WagmiProvider"],
    Outer,
    // Privy's createConfig drops wagmi's connectors and wallet discovery: browser wallets connect through Privy's
    // own window ("wallet" login method), so the picker shows the one entry that opens it.
    wallets: () => [{ id: "privy", name: label, ecosystem: "evm", icon: PRIVY_ICON, ownUi: true }],
    onlyOwnWallets: true,
    connect: async (_id, { config: wagmiConfig }) => {
      for (let i = 0; !bridge.ready && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
      if (!bridge.login || !bridge.ready)
        throw new WalletError("unavailable", "Privy isn't ready yet (check the app ID and allowed origins).");
      if (!bridge.authenticated) {
        await new Promise<void>((resolve, reject) => {
          bridge.pending = { resolve, reject };
          bridge.login!();
        }).finally(() => {
          bridge.pending = undefined;
        });
      }
      // Privy hands the (embedded or external) wallet to wagmi a moment after login
      if (getConnection(wagmiConfig).status === "connected") return;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(
            new WalletError("unavailable", "Logged in, but no wallet reached the app. Check embedded wallets in the Privy dashboard."),
          );
        }, walletTimeoutMs);
        const off = watchConnection(wagmiConfig, {
          onChange: (c) => {
            if (c.status !== "connected") return;
            clearTimeout(timer);
            off();
            resolve();
          },
        });
      });
    },
    beforeDisconnect: async () => {
      bridge.dropWallets?.();
      if (bridge.authenticated) await bridge.logout?.();
    },
  };
  return evmAdapter(opts, ext);
}
