---
"@codkit/wallet": minor
"@codkit/ui": patch
---

`@codkit/wallet/privy`: `privyAdapter({ appId, chains })` adds email, Google and passkey login with a self-custodial embedded wallet (Privy) behind the same `useWallet("evm")`. `@privy-io/react-auth` and `@privy-io/wagmi` are optional peers. Wallets can now say they open their own window (`WalletInfo.ownUi`); the `ConnectButton` picker closes itself while that window is open, reopens with the reason if login is cancelled, and skips install suggestions when such a login is offered.
