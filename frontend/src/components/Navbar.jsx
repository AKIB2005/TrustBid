import { useState } from "react";
import { Link, NavLink, useLocation, useMatch } from "react-router-dom";
import { useWeb3 } from "../context/Web3Context";

function shortenAddress(address) {
  if (!address || address.length < 10) {
    return address || "";
  }
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export default function Navbar({ theme, onToggleTheme }) {
  const { pathname } = useLocation();
  const auction = useMatch("/auction/:id");
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  const {
    account,
    balance,
    chainId,
    expectedChainId,
    expectedNetworkName,
    currentNetworkName,
    isConnected,
    isConnecting,
    isSwitchingNetwork,
    isWrongNetwork,
    error,
    clearError,
    connectWallet,
    disconnectWallet,
    switchNetwork,
  } = useWeb3();

  return (
    <header className="site-header">
      <style>{navStyles}</style>
      <div className="container topbar">
        <Link className="brand" to="/" onClick={close}>
          <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <path d="M16 2 29 7v8c0 7-6 12-13 15C9 27 3 22 3 15V7Z" fill="currentColor" />
            <path d="M10 11h12m-6 0v11" stroke="var(--on-accent)" strokeWidth="3.5" strokeLinecap="round" />
          </svg>
          TrustBid
        </Link>
        <button
          type="button"
          className="theme-toggle"
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          onClick={onToggleTheme}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            {theme === "dark" ? (
              <>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
              </>
            ) : (
              <path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z" />
            )}
          </svg>
        </button>

        {isConnected ? (
          <div className="wallet-controls" aria-label="Connected wallet">
            <div
              className={`wallet-pill ${isWrongNetwork ? "wrong-net" : ""}`}
              title={`${account} (${currentNetworkName})`}
            >
              <span
                className={`status-dot ${isWrongNetwork ? "warn" : "ok"}`}
                aria-hidden="true"
              />
              <span className="wallet-balance">
                {balance !== null ? `${balance} ETH` : "-- ETH"}
              </span>
              <span className="wallet-divider" aria-hidden="true" />
              <span className="wallet-addr">{shortenAddress(account)}</span>
            </div>
            <button
              type="button"
              className="btn-secondary wallet-disconnect"
              onClick={disconnectWallet}
              aria-label="Disconnect wallet"
            >
              Disconnect
            </button>
          </div>
        ) : (
          <button
            className="btn-primary wallet"
            type="button"
            onClick={connectWallet}
            disabled={isConnecting}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M20 8V5H5a2 2 0 0 0 0 4h16v12H5a2 2 0 0 1-2-2V7m18 6h-5v4h5" />
            </svg>
            {isConnecting ? "Connecting..." : "Connect MetaMask"}
          </button>
        )}

        <button
          type="button"
          className="menu-toggle"
          aria-label={open ? "Close navigation" : "Open navigation"}
          aria-controls="primary"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d={open ? "M5 5l14 14M5 19 19 5" : "M3 6h18M3 12h18M3 18h18"} />
          </svg>
        </button>
        <nav id="primary" aria-label="Main" className={open ? "expanded" : ""}>
          <NavLink to="/" end onClick={close}>Explore</NavLink>
          <NavLink to="/create" onClick={close}>Create Auction</NavLink>
          <NavLink to={auction ? pathname : "/auction/1"} onClick={close}>Auction Detail</NavLink>
          <NavLink to="/my-bids" onClick={close}>My Bids</NavLink>
          <NavLink to="/disputes" onClick={close}>Dispute DAO</NavLink>
        </nav>
      </div>

      {isWrongNetwork && (
        <div className="network-banner" role="alert">
          <div className="container banner-inner">
            <p className="banner-text">
              <strong>Wrong network:</strong> Connected to {currentNetworkName} (Chain ID{" "}
              {chainId}). Switch to {expectedNetworkName} (Chain ID {expectedChainId}) to use
              wallet actions.
            </p>
            <button
              type="button"
              className="btn-primary banner-action"
              onClick={switchNetwork}
              disabled={isSwitchingNetwork}
            >
              {isSwitchingNetwork
                ? "Switching..."
                : `Switch to ${expectedNetworkName}`}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="wallet-error-banner" role="alert">
          <div className="container banner-inner">
            <p className="banner-text">{error}</p>
            <button
              type="button"
              className="banner-dismiss"
              onClick={clearError}
              aria-label="Dismiss wallet error"
            >
              ×
            </button>
          </div>
        </div>
      )}
    </header>
  );
}

const navStyles = `
  .site-header { background: var(--header); border-bottom: 1px solid var(--border); }
  .topbar, .brand, #primary { display: flex; align-items: center; }
  .topbar { min-height: 76px; gap: 16px; justify-content: space-between; }
  .brand { gap: 8px; color: var(--text-h); font-size: 22px; font-weight: 800; letter-spacing: -0.7px; text-decoration: none; flex-shrink: 0; }
  .brand svg { color: var(--accent); }
  #primary { gap: clamp(14px, 2vw, 28px); }
  #primary a {
    color: var(--muted);
    padding: 26px 0 23px;
    font-size: 14px;
    font-weight: 600;
    text-decoration: none;
    border-bottom: 3px solid transparent;
    white-space: nowrap;
  }
  #primary a:hover, #primary a.active { color: var(--accent); }
  #primary a.active { border-color: currentColor; }
  .theme-toggle, .menu-toggle {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border: 1px solid var(--border);
    border-radius: 9px;
    background: transparent;
    color: var(--text);
    cursor: pointer;
    flex-shrink: 0;
  }
  .theme-toggle:hover, .menu-toggle:hover { color: var(--accent); background: var(--tint); }
  .theme-toggle { order: 1; margin-left: auto; }
  .wallet, .wallet-controls { order: 2; }
  .wallet-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .wallet-pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 9px;
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
  }
  .wallet-pill.wrong-net {
    border-color: var(--error);
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .status-dot.ok { background: var(--accent); }
  .status-dot.warn { background: var(--error); }
  .wallet-balance { color: var(--text-h); font-variant-numeric: tabular-nums; }
  .wallet-divider { width: 1px; height: 14px; background: var(--border); }
  .wallet-addr { color: var(--muted); font-family: var(--mono, ui-monospace, monospace); font-size: 12px; }
  .wallet-disconnect { padding: 9px 12px; font-size: 13px; white-space: nowrap; }
  .menu-toggle { display: none; }
  #primary { margin-left: auto; }

  .network-banner, .wallet-error-banner {
    border-top: 1px solid var(--border);
    padding-block: 10px;
  }
  .network-banner {
    background: color-mix(in srgb, var(--error) 14%, var(--surface));
  }
  .wallet-error-banner {
    background: color-mix(in srgb, var(--error) 10%, var(--surface));
  }
  .banner-inner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .banner-text {
    margin: 0;
    color: var(--text-h);
    font-size: 13px;
    line-height: 1.45;
  }
  .banner-action {
    padding: 8px 14px;
    font-size: 13px;
    flex-shrink: 0;
  }
  .banner-dismiss {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--text);
    width: 28px;
    height: 28px;
    border-radius: 6px;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .banner-dismiss:hover { background: var(--tint); color: var(--accent); }

  @media (max-width: 1120px) {
    .topbar { flex-wrap: wrap; gap: 8px; padding-block: 12px; min-height: 68px; }
    .brand { font-size: 18px; gap: 4px; }
    .brand svg { width: 26px; }
    .wallet { font-size: 12px; padding: 10px 10px; }
    .menu-toggle { display: grid; order: 3; }
    #primary { display: none; order: 4; width: 100%; }
    #primary.expanded { display: grid; gap: 4px; }
    #primary a { padding: 12px; border: 0; border-left: 3px solid transparent; }
    #primary a.active { background: var(--tint); }
  }
  @media (max-width: 560px) {
    .wallet-controls {
      order: 4;
      width: 100%;
      justify-content: space-between;
    }
    .wallet-pill {
      flex: 1;
      min-width: 0;
      justify-content: center;
      padding: 8px 10px;
      font-size: 12px;
    }
    .wallet-disconnect {
      padding: 8px 10px;
      font-size: 12px;
    }
    #primary { order: 5; }
    .banner-action { width: 100%; }
  }
  @media (max-width: 420px) {
    .topbar { gap: 6px; }
    .wallet svg { display: none; }
    .wallet { padding-inline: 8px; font-size: 12px; }
    .brand { font-size: 16px; }
    .theme-toggle, .menu-toggle { width: 38px; height: 38px; }
  }
`;
