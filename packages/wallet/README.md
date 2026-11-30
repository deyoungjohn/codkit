# @codkit/wallet

One `useWallet()` for EVM and Solana dapps. Adapters are hand-wired over the official libraries: wagmi (EIP-6963 browser wallets, optional WalletConnect) and the Wallet Standard with `@solana/kit` (Phantom, Solflare, Backpack, Solana Mobile …). Each ecosystem is one file, so a vendor can be swapped without touching the app. Why this stack: [decision 0001](../../docs/decisions/0001-wallet-kit.md).

```bash
npm install @codkit/wallet @codkit/config
npm install wagmi viem @tanstack/react-query   # EVM
npm install @solana/kit                        # Solana
```

## Setup

```tsx
import { WalletProvider } from "@codkit/wallet";
import { evmAdapter } from "@codkit/wallet/evm";
import { solanaAdapter } from "@codkit/wallet/solana";

// module scope (Vite) or useState(() => …) in a "use client" component (Next.js)
const adapters = [
  evmAdapter({ chains: ["base-sepolia", "sepolia"], env: import.meta.env }),
  solanaAdapter({ chains: ["solana-devnet"], env: import.meta.env }),
];

<WalletProvider adapters={adapters}>
  <App />
</WalletProvider>;
```

Chains are `@codkit/config` keys; RPCs resolve from your env (`VITE_BASE_SEPOLIA_RPC_URL`, `VITE_HELIUS_API_KEY` …) with public fallbacks. An app with one ecosystem passes one adapter and installs only that ecosystem's packages.

## Use

```tsx
import { useWallet } from "@codkit/wallet";

const evm = useWallet("evm");
evm.status; // "disconnected" | "connecting" | "reconnecting" | "connected"
evm.address;
evm.chain; // chain is a @codkit/config ChainConfig
evm.wallets; // discovered wallets: [{ id, name, icon, ecosystem }]
await evm.connect(evm.wallets[0].id);
await evm.signMessage("hello"); // 0x… (EIP-191)
const hash = await evm.sendTransaction({ to: "0x…", value: 10n ** 15n });
await evm.waitForTransaction(hash); // { ok: true }
await evm.switchChain("sepolia");

const sol = useWallet("solana");
await sol.signMessage("hello"); // base58
const sig = await sol.sendTransaction({
  instructions: [getTransferSolInstruction({ source: createNoopSigner(address(sol.address!)), destination, amount })],
});
```

`useWallet()` with no argument returns the first connected wallet; `useWallets()` returns all. Solana transactions are built for you: the connected wallet is the fee payer, the blockhash comes from the chain's RPC, and it's sent with the wallet's `signAndSendTransaction` (or `signTransaction` plus the RPC).

## Email and social login (Privy): `@codkit/wallet/privy`

For people with no wallet (judges, first-time users): email, Google or passkey login creates a self-custodial embedded wallet. The rest of the app sees an ordinary EVM wallet behind the same `useWallet("evm")`: `signMessage`, `signTypedData`, `sendTransaction`, the ui components, x402 payments.

```sh
pnpm add @privy-io/react-auth @privy-io/wagmi
```

```tsx
import { privyAdapter } from "@codkit/wallet/privy";

const adapters = [
  privyAdapter({ appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID!, chains: ["base-sepolia"], config: { appearance: { theme: "dark" } } }),
  solanaAdapter({ chains: ["solana-devnet"] }),
];
```

- **One Privy app per project.** An app ID holds that project's users and embedded wallets, its login methods and its allowed domains. Create it at dashboard.privy.io (free tier) and add each deployed domain to its allowed origins. The ID is public; the app secret is server-only and not needed here.
- **Privy owns the EVM connections in this mode.** Its wagmi integration turns wagmi's wallet discovery off, so the picker shows one entry, "Email or social", and browser wallets connect through Privy's window ("Continue with a wallet"). Install suggestions are hidden: email login already covers people without a wallet.
- The picker closes itself while Privy's window is open (a modal would make it unclickable) and comes back with the reason if login is cancelled or fails.
- Privy reconnects a browser wallet that already approved the site, on page load. Disconnect drops those wallets and logs out of Privy, so the disconnect sticks.
- Options: `loginMethods` (default email, Google, wallet), `label`, `clientId`, and `config` for anything else Privy takes.

## Errors

Every action throws a `WalletError` (also kept on `wallet.error`) whose message is written for people, with the library's original error on `cause`:

| `code`        | Example message                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `rejected`    | You rejected the request in OKX Wallet.                                                        |
| `pending`     | MetaMask already has a request open. Check the extension.                                      |
| `unsupported` | Phantom doesn't support signing transactions.                                                  |
| `unavailable` | No Solana wallet found. Install one (Phantom, Solflare, Backpack …), then reload.              |
| `wallet`      | HOT Wallet couldn't sign the message. An unknown RPC error occurred: (the wallet's own reason) |

## Wallet quirks handled

- **Text-only `personal_sign`:** viem sends the message hex-encoded; if a wallet refuses that (anything but a rejection), the message is retried once as plain text.
- **Disconnect that doesn't disconnect:** injected wallets keep a site approved until they revoke it. `disconnect()` asks the wallet to (`wallet_revokePermissions`); wallets without it reconnect the same account next time. `wallet.lastDisconnect` (`{ wallet, revoked: false }`) tells the UI to say so; `ConnectButton` does. Switching accounts inside the wallet is followed live.

## Options

| `evmAdapter`             |                                                                                                                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `walletConnectProjectId` | Adds WalletConnect (QR / mobile). Free project ID at dashboard.walletconnect.com; install `@walletconnect/ethereum-provider`. Its SDK loads at startup once enabled, so it's off by default. |
| `ssr`, `storage`         | Next.js: `ssr: true, storage: createStorage({ storage: cookieStorage })` keeps the connection across reloads without hydration warnings.                                                     |
| `connectors`             | Extra wagmi connectors (`coinbaseWallet`, `mock` in tests …).                                                                                                                                |

`evmAdapter(...).wagmiConfig` is the underlying wagmi config: every wagmi hook (`useReadContract`, `useBalance` …) works inside `<WalletProvider>`.

`solanaAdapter` reconnects the last wallet silently on page load (`autoConnect: false` to disable).

## Testing your app

`examples/dapp-vite/e2e` shows how to drive a dapp in headless Chromium with test wallets (an EIP-6963 provider and a Wallet Standard wallet whose signing runs in Node), locally against Anvil or for real on testnets.
