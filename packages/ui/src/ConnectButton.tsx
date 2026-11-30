import { useWallets, type Wallet, type WalletEcosystem } from "@codkit/wallet";
import { type KeyboardEvent, type MouseEvent, useEffect, useId, useRef, useState } from "react";
import { AddressPill, cx } from "./AddressPill.js";
import { ArrowUpRightIcon, XIcon } from "./icons.js";
import { sameWallet, suggestedWallets, type WalletSuggestion } from "./wallets.js";

/** Tab labels; a new ecosystem (Sui, NEAR …) only needs an adapter and a name here. */
const TABS: Record<WalletEcosystem, string> = { evm: "EVM", solana: "Solana" };
const LONG: Record<WalletEcosystem, string> = { evm: "Ethereum & EVM", solana: "Solana" };

export interface ConnectButtonProps {
  /** Which ecosystems to offer. Default: every adapter in `<WalletProvider>`. */
  ecosystems?: WalletEcosystem[];
  label?: string;
  className?: string;
  /**
   * Wallets to suggest when they aren't installed (install links on desktop, "Open in …" on mobile).
   * Default: `suggestedWallets`. Pass `[...suggestedWallets, mine]` to add, `[]` to hide the section.
   */
  suggestions?: readonly WalletSuggestion[];
  /**
   * Suggest wallets to install only while fewer than this many are detected in the browser (default 3).
   * Someone with several wallets doesn't need the section, and a long list would force the picker to scroll.
   * `Infinity` always shows it.
   */
  suggestBelow?: number;
}

/**
 * Disconnected: a button that opens a wallet picker, one tab per ecosystem. It closes once a
 * wallet connects and reopens on the first ecosystem that isn't connected yet.
 * Connected: an address pill per connected ecosystem, with disconnect.
 */
export function ConnectButton({
  ecosystems,
  label = "Connect wallet",
  className,
  suggestions = suggestedWallets,
  suggestBelow = 3,
}: ConnectButtonProps) {
  const wallets = useWallets().filter((w) => !ecosystems || ecosystems.includes(w.ecosystem));
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const connected = wallets.filter((w) => w.status === "connected" && w.address);
  const firstOpen = () => (wallets.find((w) => w.status !== "connected") ?? wallets[0])?.ecosystem;
  const [tab, setTab] = useState<WalletEcosystem | undefined>(firstOpen);

  const open = () => {
    setTab(firstOpen());
    dialog.current?.showModal();
  };

  return (
    <div className={cx("ck-connect", className)}>
      {connected.map((w) => (
        <span key={w.ecosystem} className="ck-connected">
          {w.wallet?.icon && <img className="ck-icon" src={w.wallet.icon} alt="" />}
          <AddressPill address={w.address!} chain={w.chain} />
          <button
            type="button"
            className="ck-ghost"
            onClick={() => w.disconnect().catch(() => {})}
            aria-label={`Disconnect ${LONG[w.ecosystem]}`}
          >
            <XIcon />
          </button>
        </span>
      ))}
      <button type="button" className="ck-button" onClick={open}>
        {!connected.length ? label : connected.length < wallets.length ? "Add wallet" : "Wallets"}
      </button>
      {/* closedby="any": a click on the backdrop closes it (Chrome, Edge, Firefox); `lightDismiss` covers Safari */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a pointer shortcut; Esc and the Close button already work from the keyboard */}
      <dialog
        ref={dialog}
        className="ck-dialog"
        aria-labelledby={`${id}-title`}
        {...({ closedby: "any" } as object)}
        onClick={lightDismiss}
      >
        <div className="ck-dialog-head">
          <h2 id={`${id}-title`} className="ck-dialog-title">
            Connect a wallet
          </h2>
          <button type="button" className="ck-ghost" onClick={() => dialog.current?.close()} aria-label="Close">
            <XIcon />
          </button>
        </div>
        {wallets.length > 1 && <Tabs wallets={wallets} value={tab} onChange={setTab} />}
        {wallets
          .filter((w) => w.ecosystem === (tab ?? wallets[0]?.ecosystem))
          .map((w) => (
            <Panel
              key={w.ecosystem}
              wallet={w}
              // a login service (email, social) already covers people without a wallet
              suggestions={w.wallets.length < suggestBelow && !w.wallets.some((x) => x.ownUi) ? suggestions : []}
              onConnected={() => dialog.current?.close()}
              onLeave={() => dialog.current?.close()}
              onReturn={() => !dialog.current?.open && dialog.current?.showModal()}
            />
          ))}
      </dialog>
    </div>
  );
}

/** Fallback for browsers without `closedby`: a click whose target is the dialog itself but lands outside its box hit the backdrop. */
function lightDismiss(e: MouseEvent<HTMLDialogElement>) {
  const dialog = e.currentTarget;
  if ("closedBy" in dialog || e.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) dialog.close();
}

function Tabs({
  wallets,
  value,
  onChange,
}: {
  wallets: Wallet[];
  value: WalletEcosystem | undefined;
  onChange: (e: WalletEcosystem) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  // Arrow keys move between tabs (WAI-ARIA tabs pattern)
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (i + d + wallets.length) % wallets.length;
    onChange(wallets[next]!.ecosystem);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Ecosystem" className="ck-tabs">
      {wallets.map((w, i) => {
        const selected = w.ecosystem === value;
        return (
          <button
            key={w.ecosystem}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-${w.ecosystem}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className="ck-tab"
            onClick={() => onChange(w.ecosystem)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {TABS[w.ecosystem]}
            {w.status === "connected" && <span className="ck-dot" role="img" aria-label="connected" />}
          </button>
        );
      })}
    </div>
  );
}

/** Phones and tablets have no wallet extensions; wallets open the dapp in their own app instead. Client-only (false during SSR). */
function useMobile(): boolean {
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const ua = navigator.userAgent;
    // iPadOS reports a desktop Safari user agent, so also look for a touch Mac
    setMobile(/Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1));
  }, []);
  return mobile;
}

function Panel({
  wallet: w,
  suggestions,
  onConnected,
  onLeave,
  onReturn,
}: {
  wallet: Wallet;
  suggestions: readonly WalletSuggestion[];
  onConnected: () => void;
  /** Close the picker for a wallet that opens its own window (a modal picker would make that window unclickable). */
  onLeave?: () => void;
  /** Reopen it to show why that didn't work. */
  onReturn?: () => void;
}) {
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const mobile = useMobile();
  const kept = w.lastDisconnect && !w.lastDisconnect.revoked ? w.lastDisconnect.wallet : undefined;
  const missing = suggestions.filter((s) => s.ecosystems.includes(w.ecosystem) && !w.wallets.some((x) => sameWallet(x.name, s.name)));

  const pick = async (id: string) => {
    setPending(id);
    setError(undefined);
    const ownUi = w.wallets.find((x) => x.id === id)?.ownUi;
    if (ownUi) onLeave?.();
    try {
      await w.connect(id);
      onConnected();
    } catch (e) {
      // adapters throw WalletError with a message meant for people
      setError(e instanceof Error ? e.message : String(e));
      if (ownUi) onReturn?.();
    } finally {
      setPending(undefined);
    }
  };

  if (w.status === "connected" && w.address) {
    return (
      <section role="tabpanel" className="ck-panel" aria-label={LONG[w.ecosystem]}>
        <div className="ck-current">
          {w.wallet?.icon ? <img className="ck-icon" src={w.wallet.icon} alt="" /> : <span className="ck-icon" />}
          <div>
            <div>{w.wallet?.name}</div>
            <AddressPill address={w.address} chain={w.chain} />
          </div>
          <button type="button" className="ck-ghost" onClick={() => w.disconnect().catch(() => {})}>
            Disconnect
          </button>
        </div>
        <p className="ck-muted">To use another address, switch accounts in {w.wallet?.name ?? "your wallet"}; this page follows it.</p>
      </section>
    );
  }

  return (
    <section role="tabpanel" className="ck-panel" aria-label={LONG[w.ecosystem]}>
      {!w.wallets.length && (
        <p className="ck-muted">
          {mobile
            ? `Open this page in a wallet app to connect.`
            : `No ${LONG[w.ecosystem]} wallet found in this browser.${missing.length ? " Install one, then reload." : ""}`}
        </p>
      )}
      {(w.wallets.length > 0 || missing.length > 0) && (
        <ul className="ck-list">
          {w.wallets.map((option) => (
            <li key={option.id}>
              <button type="button" className="ck-option" disabled={!!pending} onClick={() => pick(option.id)}>
                {option.icon ? <img className="ck-icon" src={option.icon} alt="" /> : <span className="ck-icon" />}
                <span>{option.name}</span>
                {pending === option.id && <span className="ck-muted">Check your wallet…</span>}
              </button>
            </li>
          ))}
          {missing.length > 0 && (
            <li className="ck-list-heading" aria-hidden={!w.wallets.length}>
              {w.wallets.length ? "Get a wallet" : ""}
            </li>
          )}
          {missing.map((s) => {
            const open = mobile && s.openIn ? s.openIn(window.location.href) : undefined;
            return (
              <li key={s.name}>
                <a className="ck-option ck-suggestion" href={open ?? s.install} target={open ? undefined : "_blank"} rel="noreferrer">
                  <span className="ck-icon ck-letter" aria-hidden="true">
                    {s.name[0]}
                  </span>
                  <span>{open ? `Open in ${s.name}` : s.name}</span>
                  <span className="ck-muted ck-suggestion-cta">
                    {!open && "Install"}
                    <ArrowUpRightIcon />
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {kept && (
        <p className="ck-note">
          {kept.name} keeps this site connected after a disconnect, so it will reconnect the same address. To use another one, switch
          accounts in {kept.name} first, or remove this site from its connected sites.
        </p>
      )}
      {error && (
        <p role="alert" className="ck-error">
          {error}
        </p>
      )}
    </section>
  );
}
