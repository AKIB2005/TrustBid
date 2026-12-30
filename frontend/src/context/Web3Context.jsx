import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BrowserProvider, formatEther } from "ethers";

const Web3Context = createContext(null);

const DISCONNECT_STORAGE_KEY = "trustbid_wallet_disconnected";
const DEFAULT_CHAIN_ID = 11155111; // Ethereum Sepolia

const KNOWN_NETWORKS = {
  1: "Ethereum Mainnet",
  5: "Goerli Testnet",
  10: "Optimism",
  56: "BNB Smart Chain",
  137: "Polygon",
  42161: "Arbitrum One",
  80002: "Polygon Amoy",
  8453: "Base",
  84532: "Base Sepolia",
  11155111: "Ethereum Sepolia",
  31337: "Hardhat Local",
};

function parseChainId(raw) {
  if (raw === null || raw === undefined || raw === "") {
    return null;
  }
  if (typeof raw === "bigint") {
    return Number(raw);
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = trimmed.startsWith("0x") || trimmed.startsWith("0X")
      ? Number.parseInt(trimmed, 16)
      : Number.parseInt(trimmed, 10);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function getExpectedChainId() {
  const parsed = parseChainId(import.meta.env.VITE_CHAIN_ID);
  return parsed ?? DEFAULT_CHAIN_ID;
}

function getNetworkName(id) {
  if (id === null || id === undefined) {
    return "Unknown Network";
  }
  return KNOWN_NETWORKS[id] || `Chain #${id}`;
}

function formatBalanceEth(rawBalance) {
  const eth = formatEther(rawBalance);
  const num = Number.parseFloat(eth);
  if (!Number.isFinite(num)) {
    return "0.0000";
  }
  if (num > 0 && num < 0.0001) {
    return "<0.0001";
  }
  return num.toFixed(4);
}

function getDisconnectFlag() {
  try {
    return localStorage.getItem(DISCONNECT_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function setDisconnectFlag(disconnected) {
  try {
    if (disconnected) {
      localStorage.setItem(DISCONNECT_STORAGE_KEY, "true");
    } else {
      localStorage.removeItem(DISCONNECT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
}

function getErrorCode(err) {
  return err?.code ?? err?.info?.error?.code ?? err?.error?.code;
}

/**
 * MetaMask Wallet Connection, Balance, and Network Guard Context (Ethers.js v6)
 */
export function Web3Provider({ children }) {
  const expectedChainId = useMemo(() => getExpectedChainId(), []);
  const expectedNetworkName = useMemo(
    () => getNetworkName(expectedChainId),
    [expectedChainId]
  );

  const [account, setAccount] = useState(null);
  const [signer, setSigner] = useState(null);
  const [provider, setProvider] = useState(null);
  const [balance, setBalance] = useState(null);
  const [chainId, setChainId] = useState(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false);
  const [error, setError] = useState(null);

  const accountRef = useRef(null);
  const syncSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const isMetaMaskInstalled =
    typeof window !== "undefined" && Boolean(window.ethereum);

  const clearWalletState = useCallback(() => {
    syncSeqRef.current += 1;
    accountRef.current = null;
    setAccount(null);
    setSigner(null);
    setProvider(null);
    setBalance(null);
    setChainId(null);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const syncWalletState = useCallback(async (selectedAccount) => {
    if (!window.ethereum || !selectedAccount) {
      clearWalletState();
      return;
    }

    const seq = ++syncSeqRef.current;

    try {
      const nextProvider = new BrowserProvider(window.ethereum);
      const [network, nextSigner] = await Promise.all([
        nextProvider.getNetwork(),
        nextProvider.getSigner(selectedAccount),
      ]);

      if (!mountedRef.current || seq !== syncSeqRef.current) {
        return;
      }

      const resolvedAddress = nextSigner.address || selectedAccount;
      const nextChainId = parseChainId(network.chainId);

      accountRef.current = resolvedAddress;
      setProvider(nextProvider);
      setSigner(nextSigner);
      setAccount(resolvedAddress);
      setChainId(nextChainId);

      try {
        const rawBalance = await nextProvider.getBalance(resolvedAddress);
        if (!mountedRef.current || seq !== syncSeqRef.current) {
          return;
        }
        setBalance(formatBalanceEth(rawBalance));
        setError(null);
      } catch {
        if (!mountedRef.current || seq !== syncSeqRef.current) {
          return;
        }
        setBalance(null);
        setError("Wallet connected, but failed to fetch ETH balance.");
      }
    } catch {
      if (!mountedRef.current || seq !== syncSeqRef.current) {
        return;
      }
      clearWalletState();
      setError("Failed to read wallet state from MetaMask. Please try again.");
    }
  }, [clearWalletState]);

  const connectWallet = useCallback(async () => {
    if (!window.ethereum) {
      setError(
        "MetaMask is not installed. Please install the MetaMask extension to connect."
      );
      return;
    }

    setIsConnecting(true);
    setError(null);

    try {
      const accounts = await window.ethereum.request({
        method: "eth_requestAccounts",
      });

      if (!mountedRef.current) {
        return;
      }

      if (!Array.isArray(accounts) || accounts.length === 0) {
        clearWalletState();
        setError("No MetaMask accounts were returned. Unlock MetaMask and try again.");
        return;
      }

      setDisconnectFlag(false);
      await syncWalletState(accounts[0]);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      const code = getErrorCode(err);
      if (code === 4001) {
        setError("Wallet connection request was rejected in MetaMask.");
      } else if (code === -32002) {
        setError(
          "A MetaMask connection request is already pending. Open MetaMask to approve it."
        );
      } else {
        setError("Unable to connect to MetaMask. Please try again.");
      }
    } finally {
      if (mountedRef.current) {
        setIsConnecting(false);
      }
    }
  }, [clearWalletState, syncWalletState]);

  const disconnectWallet = useCallback(() => {
    setDisconnectFlag(true);
    clearWalletState();
    setError(null);
  }, [clearWalletState]);

  const switchNetwork = useCallback(async () => {
    if (!window.ethereum) {
      setError("MetaMask is not installed. Install MetaMask to switch networks.");
      return false;
    }

    const hexChainId = `0x${expectedChainId.toString(16)}`;
    setIsSwitchingNetwork(true);
    setError(null);

    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: hexChainId }],
      });

      if (mountedRef.current && accountRef.current) {
        await syncWalletState(accountRef.current);
      }
      return true;
    } catch (err) {
      if (!mountedRef.current) {
        return false;
      }
      const code = getErrorCode(err);
      if (code === 4001) {
        setError(
          `Network switch to ${expectedNetworkName} was rejected in MetaMask.`
        );
      } else if (code === 4902) {
        setError(
          `${expectedNetworkName} (Chain ID ${expectedChainId}) is not available in your MetaMask wallet. Please add it in MetaMask and try again.`
        );
      } else if (code === -32002) {
        setError(
          "A network switch request is already pending in MetaMask. Open MetaMask to continue."
        );
      } else {
        setError(
          `Failed to switch to ${expectedNetworkName}. Please switch manually in MetaMask.`
        );
      }
      return false;
    } finally {
      if (mountedRef.current) {
        setIsSwitchingNetwork(false);
      }
    }
  }, [expectedChainId, expectedNetworkName, syncWalletState]);

  const refreshBalance = useCallback(async () => {
    if (!accountRef.current || !window.ethereum) {
      return;
    }
    await syncWalletState(accountRef.current);
  }, [syncWalletState]);

  useEffect(() => {
    mountedRef.current = true;

    const ethereum = typeof window !== "undefined" ? window.ethereum : null;
    if (!ethereum) {
      return () => {
        mountedRef.current = false;
      };
    }

    // Silently restore previously authorized connection unless explicitly disconnected.
    if (!getDisconnectFlag()) {
      ethereum
        .request({ method: "eth_accounts" })
        .then((accounts) => {
          if (!mountedRef.current || getDisconnectFlag()) {
            return;
          }
          if (Array.isArray(accounts) && accounts.length > 0) {
            syncWalletState(accounts[0]);
          }
        })
        .catch(() => {
          // Do not surface noisy errors during passive page-load restore.
        });
    }

    const handleAccountsChanged = (accounts) => {
      if (!mountedRef.current) {
        return;
      }
      if (!Array.isArray(accounts) || accounts.length === 0) {
        clearWalletState();
        return;
      }
      if (getDisconnectFlag() && !accountRef.current) {
        return;
      }
      setDisconnectFlag(false);
      syncWalletState(accounts[0]);
    };

    const handleChainChanged = (newChainHex) => {
      if (!mountedRef.current) {
        return;
      }
      const nextChainId = parseChainId(newChainHex);
      if (accountRef.current) {
        setChainId(nextChainId);
        syncWalletState(accountRef.current);
      }
    };

    ethereum.on?.("accountsChanged", handleAccountsChanged);
    ethereum.on?.("chainChanged", handleChainChanged);

    return () => {
      mountedRef.current = false;
      ethereum.removeListener?.("accountsChanged", handleAccountsChanged);
      ethereum.removeListener?.("chainChanged", handleChainChanged);
    };
  }, [clearWalletState, syncWalletState]);

  const isConnected = Boolean(account);
  const isWrongNetwork =
    isConnected && chainId !== null && chainId !== expectedChainId;
  const currentNetworkName = useMemo(() => getNetworkName(chainId), [chainId]);

  const value = useMemo(
    () => ({
      account,
      signer,
      provider,
      balance,
      chainId,
      expectedChainId,
      expectedNetworkName,
      currentNetworkName,
      isConnected,
      isConnecting,
      isSwitchingNetwork,
      isWrongNetwork,
      isMetaMaskInstalled,
      error,
      clearError,
      connectWallet,
      disconnectWallet,
      switchNetwork,
      refreshBalance,
    }),
    [
      account,
      signer,
      provider,
      balance,
      chainId,
      expectedChainId,
      expectedNetworkName,
      currentNetworkName,
      isConnected,
      isConnecting,
      isSwitchingNetwork,
      isWrongNetwork,
      isMetaMaskInstalled,
      error,
      clearError,
      connectWallet,
      disconnectWallet,
      switchNetwork,
      refreshBalance,
    ]
  );

  return <Web3Context.Provider value={value}>{children}</Web3Context.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useWeb3() {
  const context = useContext(Web3Context);
  if (!context) {
    throw new Error("useWeb3 must be used within a Web3Provider");
  }
  return context;
}
