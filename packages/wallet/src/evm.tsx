/**
 * EVM adapter over wagmi. Import from `@codkit/wallet/evm` (needs `wagmi`, `viem`, `@tanstack/react-query`).
 *
 * Browser wallets are discovered through EIP-6963. WalletConnect is added only when you pass
 * `walletConnectProjectId` (free at dashboard.walletconnect.com) and install `@walletconnect/ethereum-provider`.
 */
import { type ChainConfig, type ChainRef, type Env, getChain } from "@codkit/config";
import { viemChain, viemTransport } from "@codkit/config/viem";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ComponentType, Fragment, type ReactNode } from "react";
import type { Chain } from "viem";
import { type Config, type Connector, type CreateConnectorFn, createConfig, type Storage, WagmiProvider } from "wagmi";
import {
  connect,
  disconnect,
  getConnection,
  getConnectors,
  sendTransaction,
  signMessage,
  signTypedData,
  switchChain,
  waitForTransactionReceipt,
  watchConnection,
  watchConnectors,
} from "wagmi/actions";
import { injected, walletConnect } from "wagmi/connectors";
import { WalletError } from "./errors.js";
import { createStore, toWalletError } from "./store.js";
import type { EvmWalletActions, WalletAdapter, WalletInfo, WalletSnapshot } from "./types.js";

export interface EvmAdapterOptions {
  /** EVM chains, default first: `["base-sepolia", "sepolia"]`. */
  chains: readonly ChainRef[];
  /** Env for RPC resolution (`@codkit/config`); pass your public env in the browser. */
  env?: Env;
  /** Enables the WalletConnect connector (QR / mobile). Requires `@walletconnect/ethereum-provider`. */
  walletConnectProjectId?: string;
  /** Shown by WalletConnect wallets. */
  app?: { name: string; url?: string; icon?: string; description?: string };
  /** Next.js: `true`, plus `storage: createStorage({ storage: cookieStorage })` to keep the connection across SSR. */
  ssr?: boolean;
  storage?: Storage;
  /** Extra wagmi connectors (e.g. `mock` in tests, `coinbaseWallet`). */
  connectors?: CreateConnectorFn[];
  queryClient?: QueryClient;
}

/**
 * Hooks for adapters built on this one (`@codkit/wallet/privy`): a different wagmi `createConfig` and
 * `WagmiProvider`, a provider around everything, and wallets that connect their own way.
 * @internal
 */
export interface EvmAdapterExtension {
  createConfig?: typeof createConfig;
  WagmiProvider?: ComponentType<{ config: Config; children: ReactNode }>;
  Outer?: ComponentType<{ children: ReactNode }>;
  /** Extra entries for the wallet list, first. */
  wallets?: () => WalletInfo[];
  /** List only `wallets` (Privy: it owns every connection, browser wallets included, and turns wagmi's discovery off). */
  onlyOwnWallets?: boolean;
  /** Connect one of the extra wallets. Resolve once wagmi has a connection. */
  connect?: (walletId: string, ctx: { config: Config }) => Promise<void>;
  /** Runs before wagmi disconnects (e.g. to log out of Privy). */
  beforeDisconnect?: () => Promise<void>;
}

export type EvmAdapter = WalletAdapter<"evm"> &
  EvmWalletActions & {
    /** The wagmi config, so the app can use wagmi hooks and actions directly. */
    wagmiConfig: Config;
    queryClient: QueryClient;
  };

export function evmAdapter(opts: EvmAdapterOptions, ext: EvmAdapterExtension = {}): EvmAdapter {
  const chainConfigs = opts.chains.map(getChain);
  if (!chainConfigs.length) throw new Error("evmAdapter: pass at least one chain");
  for (const c of chainConfigs) if (c.ecosystem !== "evm") throw new Error(`evmAdapter: ${c.key} is not an EVM chain`);
  const env = opts.env ? { env: opts.env } : {};
  const viemChains = chainConfigs.map((c) => viemChain(c, env)) as [Chain, ...Chain[]];
  const transports = Object.fromEntries(chainConfigs.map((c) => [c.chainId!, viemTransport(c, env)]));

  const connectors: CreateConnectorFn[] = [injected(), ...(opts.connectors ?? [])];
  if (opts.walletConnectProjectId) {
    connectors.push(
      walletConnect({
        projectId: opts.walletConnectProjectId,
        showQrModal: true,
        ...(opts.app && {
          metadata: {
            name: opts.app.name,
            description: opts.app.description ?? "",
            url: opts.app.url ?? "",
            icons: opts.app.icon ? [opts.app.icon] : [],
          },
        }),
      }),
    );
  }

  const wagmiConfig = (ext.createConfig ?? createConfig)({
    chains: viemChains,
    connectors,
    transports,
    ...(opts.ssr !== undefined && { ssr: opts.ssr }),
    ...(opts.storage && { storage: opts.storage }),
  });
  const queryClient = opts.queryClient ?? new QueryClient();

  const byChainId = new Map(chainConfigs.map((c) => [c.chainId!, c]));
  const info = (c: Connector): WalletInfo => ({ id: c.id, name: c.name, ecosystem: "evm", ...(c.icon && { icon: c.icon }) });
  /**
   * wagmi always includes a generic `injected` connector that reads `window.ethereum`. It is a real choice
   * only for wallets that predate EIP-6963: hide it when the wallets announced themselves (it would duplicate
   * them) and when nothing defines `window.ethereum` (connecting could only fail).
   */
  const listWallets = (): WalletInfo[] => {
    const all = getConnectors(wagmiConfig);
    const announced = all.some((c) => c.type === "injected" && c.id !== "injected");
    const legacy = typeof window !== "undefined" && "ethereum" in window;
    if (ext.onlyOwnWallets) return ext.wallets?.() ?? [];
    return [...(ext.wallets?.() ?? []), ...all.filter((c) => !(c.id === "injected" && (announced || !legacy))).map(info)];
  };

  const read = (): Omit<WalletSnapshot, "wallets" | "chains" | "ecosystem"> => {
    const c = getConnection(wagmiConfig);
    const chain: ChainConfig =
      (c.chainId !== undefined && byChainId.get(c.chainId)) || byChainId.get(wagmiConfig.state.chainId) || chainConfigs[0]!;
    return { status: c.status, chain, ...(c.address && { address: c.address }), ...(c.connector && { wallet: info(c.connector) }) };
  };
  const store = createStore<WalletSnapshot>({ ecosystem: "evm", wallets: listWallets(), chains: chainConfigs, ...read() });
  // explicit undefineds so a disconnect clears the previous address and wallet
  const refresh = () => store.set({ address: undefined, wallet: undefined, ...read() });

  const run = async <T,>(action: string, fn: () => Promise<T>, wallet = store.get().wallet?.name): Promise<T> => {
    try {
      const r = await fn();
      store.set({ error: undefined });
      return r;
    } catch (e) {
      const err = toWalletError(e, { ...(wallet && { wallet }), action });
      store.set({ error: err });
      throw err;
    }
  };

  /** EIP-191 sign. viem sends `personal_sign` hex-encoded; some wallets only take the text, so retry with it. */
  const sign = async (message: string | Uint8Array): Promise<`0x${string}`> => {
    try {
      return await signMessage(wagmiConfig, { message: typeof message === "string" ? message : { raw: message } });
    } catch (e) {
      const err = toWalletError(e);
      if (typeof message !== "string" || err.code === "rejected" || err.code === "pending") throw e;
      const { connector, address } = getConnection(wagmiConfig);
      const provider = (await connector?.getProvider()) as
        | { request(a: { method: string; params: unknown[] }): Promise<unknown> }
        | undefined;
      if (!provider || !address) throw e;
      const sig = await provider.request({ method: "personal_sign", params: [message, address] }).catch(() => {
        throw e; // report the first failure, which says what the wallet disliked
      });
      if (typeof sig !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(sig)) throw e;
      return sig as `0x${string}`;
    }
  };

  /** Ask the wallet to forget this site. Wallets without `wallet_revokePermissions` keep it approved. */
  const revoke = async (connector: Connector): Promise<boolean> => {
    try {
      const provider = (await connector.getProvider()) as
        | { request(a: { method: string; params: unknown[] }): Promise<unknown> }
        | undefined;
      if (!provider) return false;
      await Promise.race([
        provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 1500)),
      ]);
      return true;
    } catch {
      return false;
    }
  };

  // biome-ignore lint/correctness/noComponentHookFactories: created once per adapter (outside render), closing over its config
  const Provider = ({ children }: { children: ReactNode }) => {
    if (!ext.WagmiProvider && !ext.Outer)
      return (
        <WagmiProvider config={wagmiConfig}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </WagmiProvider>
      );
    const Wagmi = ext.WagmiProvider ?? WagmiProvider;
    const Outer = ext.Outer ?? Fragment;
    return (
      <Outer>
        <QueryClientProvider client={queryClient}>
          <Wagmi config={wagmiConfig}>{children}</Wagmi>
        </QueryClientProvider>
      </Outer>
    );
  };

  return {
    ecosystem: "evm",
    wagmiConfig,
    queryClient,
    Provider,
    getSnapshot: store.get,
    subscribe: store.subscribe,
    mount() {
      const offConn = watchConnection(wagmiConfig, { onChange: () => refresh() });
      const offList = watchConnectors(wagmiConfig, { onChange: () => store.set({ wallets: listWallets() }) });
      store.set({ wallets: listWallets() });
      refresh();
      return () => {
        offConn();
        offList();
      };
    },
    connect: (walletId) => {
      const own = walletId ? ext.wallets?.().find((w) => w.id === walletId) : undefined;
      if (own && ext.connect)
        return run(
          "connect",
          async () => {
            await ext.connect!(own.id, { config: wagmiConfig });
            store.set({ lastDisconnect: undefined });
            refresh();
          },
          own.name,
        );
      const all = getConnectors(wagmiConfig);
      const id = walletId ?? listWallets()[0]?.id;
      const connector = all.find((c) => c.id === id || c.uid === id);
      return run(
        "connect",
        async () => {
          if (!connector) {
            throw new WalletError(
              "unavailable",
              walletId ? `No EVM wallet "${walletId}".` : "No EVM wallet found. Install a browser wallet, then reload.",
            );
          }
          if (getConnection(wagmiConfig).connector?.uid === connector.uid) return;
          await connect(wagmiConfig, { connector, chainId: read().chain.chainId! });
          store.set({ lastDisconnect: undefined });
          refresh();
        },
        connector?.name,
      );
    },
    disconnect: () =>
      run("disconnect", async () => {
        const { connector } = getConnection(wagmiConfig);
        await ext.beforeDisconnect?.();
        const revoked = connector ? await revoke(connector) : true;
        await disconnect(wagmiConfig);
        refresh();
        if (connector) store.set({ lastDisconnect: { wallet: info(connector), revoked } });
      }),
    signMessage: (message) => run("sign the message", () => sign(message)),
    signTypedData: (data) =>
      run("sign the message", async () => {
        const want = Number(data.domain.chainId);
        if (want && want !== read().chain.chainId && byChainId.has(want)) {
          await switchChain(wagmiConfig, { chainId: want });
          refresh();
        }
        return signTypedData(wagmiConfig, data as Parameters<typeof signTypedData>[1]);
      }),
    sendTransaction: (tx) =>
      run("send the transaction", () =>
        sendTransaction(wagmiConfig, {
          to: tx.to,
          ...(tx.value !== undefined && { value: tx.value }),
          ...(tx.data && { data: tx.data }),
          chainId: read().chain.chainId!,
        }),
      ),
    switchChain: (ref) =>
      run("switch network", async () => {
        const c = getChain(ref);
        if (!byChainId.has(c.chainId ?? -1))
          throw new WalletError("unsupported", `switchChain: ${c.key} is not one of this adapter's chains`);
        if (getConnection(wagmiConfig).status === "connected") await switchChain(wagmiConfig, { chainId: c.chainId! });
        else wagmiConfig.setState((s) => ({ ...s, chainId: c.chainId! }));
        refresh();
      }),
    waitForTransaction: async (hash, o) => {
      const r = await waitForTransactionReceipt(wagmiConfig, {
        hash: hash as `0x${string}`,
        chainId: read().chain.chainId!,
        ...(o?.timeoutMs !== undefined && { timeout: o.timeoutMs }),
      });
      return { ok: r.status === "success" };
    },
  };
}
