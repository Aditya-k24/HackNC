"use client";

import { useState, useCallback, useEffect } from "react";
import { useAccount, useConnect, useDisconnect, useConfig, useSwitchChain } from "wagmi";
import { getWalletClient } from "@wagmi/core";
import { createPublicClient, http, encodeFunctionData, getAbiItem, getFunctionSelector, toHex, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { MOCK_VAULT_ABI, ETH_TOKEN } from "@/lib/mockVaultAbi";

const MOCK_VAULT_ADDRESS = (process.env.NEXT_PUBLIC_MOCK_VAULT_ADDRESS || "") as `0x${string}`;

type SmartWalletClient = Awaited<ReturnType<typeof import("@account-kit/wallet-client").createSmartWalletClient>>;
type GrantPermissionsResult = Awaited<ReturnType<SmartWalletClient["grantPermissions"]>>;

export default function SessionKeysPoCPage() {
  const config = useConfig();
  const { address: eoaAddress, isConnected } = useAccount();
  const { connect, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();

  const [client, setClient] = useState<SmartWalletClient | null>(null);
  const [smartAccountAddress, setSmartAccountAddress] = useState<string | null>(null);
  const [sessionKeySigner, setSessionKeySigner] = useState<import("@aa-sdk/core").SmartAccountSigner | null>(null);
  const [sessionKeyAddress, setSessionKeyAddress] = useState<string | null>(null); // session key address for per-session limits
  const [permissions, setPermissions] = useState<GrantPermissionsResult | null>(null);

  const [step1Status, setStep1Status] = useState<string>("");
  const [step2Status, setStep2Status] = useState<string>("");
  const [pingStatus, setPingStatus] = useState<string>("");
  const [withdrawStatus, setWithdrawStatus] = useState<string>("");
  const [withdrawalCount, setWithdrawalCount] = useState<number>(0); // local count for optimistic UI; chain value in withdrawalCountEth
  const [withdrawalCountEth, setWithdrawalCountEth] = useState<number>(0); // from chain, per session key
  const [depositVaultStatus, setDepositVaultStatus] = useState<string>("");
  const [loading, setLoading] = useState<string | null>(null);
  const [vaultBalanceWei, setVaultBalanceWei] = useState<bigint | null>(null);
  const [refreshBalanceTrigger, setRefreshBalanceTrigger] = useState(0);
  const [vaultOwner, setVaultOwner] = useState<string | null>(null);
  const [maxWithdrawalsEth, setMaxWithdrawalsEth] = useState<number>(2);
  const [withdrawalLimitEth, setWithdrawalLimitEth] = useState<bigint | null>(null); // null or 0 = no limit
  const [totalWithdrawnEth, setTotalWithdrawnEth] = useState<bigint | null>(null); // total wei already withdrawn by this account (for limit display)
  const [setLimitsStatus, setSetLimitsStatus] = useState<string>("");
  const [withdrawToAddress, setWithdrawToAddress] = useState<string>(""); // Optional: send ETH here (e.g. EOA) to avoid smart account receive() failure
  const [withdrawAmountWei, setWithdrawAmountWei] = useState<string>("1"); // Amount in wei to withdraw (arbitrary)

  const DEPOSIT_AMOUNT_WEI = 100000000000000n; // 0.0001 ETH

  // Read vault owner and ETH token limits (for display and admin)
  useEffect(() => {
    if (!MOCK_VAULT_ADDRESS || MOCK_VAULT_ADDRESS === "0x") return;
    const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || (process.env.NEXT_PUBLIC_ALCHEMY_API_KEY ? `https://eth-sepolia.g.alchemy.com/v2/${process.env.NEXT_PUBLIC_ALCHEMY_API_KEY}` : "");
    if (!rpcUrl) return;
    const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
    let cancelled = false;
    Promise.all([
      publicClient.readContract({ address: MOCK_VAULT_ADDRESS, abi: MOCK_VAULT_ABI, functionName: "owner" }),
      publicClient.readContract({ address: MOCK_VAULT_ADDRESS, abi: MOCK_VAULT_ABI, functionName: "maxWithdrawalsPerAccount", args: [ETH_TOKEN as `0x${string}`] }),
      publicClient.readContract({ address: MOCK_VAULT_ADDRESS, abi: MOCK_VAULT_ABI, functionName: "withdrawalLimitPerAccount", args: [ETH_TOKEN as `0x${string}`] }),
    ])
      .then(([owner, maxW, limit]) => {
        if (!cancelled) {
          setVaultOwner(owner as string);
          setMaxWithdrawalsEth(Number(maxW));
          setWithdrawalLimitEth((limit as bigint) === 0n ? null : (limit as bigint));
        }
      })
      .catch(() => { if (!cancelled) { setVaultOwner(null); setMaxWithdrawalsEth(2); setWithdrawalLimitEth(null); } });
    return () => { cancelled = true; };
  }, [refreshBalanceTrigger]);

  // Read vault balance and per-session-key total withdrawn / withdrawal count
  useEffect(() => {
    if (!smartAccountAddress || !MOCK_VAULT_ADDRESS || MOCK_VAULT_ADDRESS === "0x") return;
    const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || (process.env.NEXT_PUBLIC_ALCHEMY_API_KEY ? `https://eth-sepolia.g.alchemy.com/v2/${process.env.NEXT_PUBLIC_ALCHEMY_API_KEY}` : "");
    if (!rpcUrl) return;
    const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
    let cancelled = false;
    const skAddr = sessionKeyAddress as `0x${string}` | null;
    const reads = [
      publicClient.readContract({
        address: MOCK_VAULT_ADDRESS,
        abi: MOCK_VAULT_ABI,
        functionName: "balances",
        args: [ETH_TOKEN as `0x${string}`, smartAccountAddress as `0x${string}`],
      }),
    ];
    if (skAddr) {
      reads.push(
        publicClient.readContract({
          address: MOCK_VAULT_ADDRESS,
          abi: MOCK_VAULT_ABI,
          functionName: "totalWithdrawn",
          args: [ETH_TOKEN as `0x${string}`, smartAccountAddress as `0x${string}`, skAddr],
        }),
        publicClient.readContract({
          address: MOCK_VAULT_ADDRESS,
          abi: MOCK_VAULT_ABI,
          functionName: "withdrawalCount",
          args: [ETH_TOKEN as `0x${string}`, smartAccountAddress as `0x${string}`, skAddr],
        })
      );
    }
    Promise.all(reads)
      .then((results) => {
        if (!cancelled) {
          setVaultBalanceWei(results[0] as bigint);
          if (skAddr && results.length >= 3) {
            setTotalWithdrawnEth(results[1] as bigint);
            setWithdrawalCountEth(Number(results[2]));
          } else {
            setTotalWithdrawnEth(null);
            setWithdrawalCountEth(0);
          }
        }
      })
      .catch(() => { if (!cancelled) { setVaultBalanceWei(null); setTotalWithdrawnEth(null); setWithdrawalCountEth(0); } });
    return () => { cancelled = true; };
  }, [smartAccountAddress, sessionKeyAddress, refreshBalanceTrigger]);

  const log = useCallback((label: string, ...args: unknown[]) => {
    console.log(`[SessionKeysPoC] ${label}`, ...args);
  }, []);

  // Button 1: Connect & Create Smart Account
  const handleConnectAndCreateAccount = useCallback(async () => {
    if (!eoaAddress) {
      setStep1Status("Connect wallet first.");
      return;
    }
    const apiKey = process.env.NEXT_PUBLIC_ALCHEMY_API_KEY;
    const sepoliaRpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL;
    if (!apiKey && !sepoliaRpcUrl?.trim()) {
      setStep1Status("Set NEXT_PUBLIC_ALCHEMY_API_KEY or NEXT_PUBLIC_SEPOLIA_RPC_URL in .env and restart dev server.");
      return;
    }
    setLoading("step1");
    setStep1Status("Creating smart account…");
    try {
      const { createSmartWalletClient } = await import("@account-kit/wallet-client");
      const { alchemy, sepolia } = await import("@account-kit/infra");
      const { WalletClientSigner } = await import("@aa-sdk/core");

      // Always request switch to Sepolia so the wallet and connector stay in sync
      setStep1Status("Switching to Sepolia…");
      await switchChainAsync({ chainId: sepolia.id });
      // Let the connector and wallet state update before requesting the client
      await new Promise((r) => setTimeout(r, 600));

      setStep1Status("Getting wallet…");
      const walletClient = await getWalletClient(config, {
        chainId: sepolia.id,
        assertChainId: false,
      });
      if (!walletClient) {
        setStep1Status("Could not get wallet. Switch your wallet to Sepolia and try again.");
        setLoading(null);
        return;
      }

      // Use NEXT_PUBLIC_SEPOLIA_RPC_URL from env when set; otherwise build from API key.
      const rpcUrl =
        sepoliaRpcUrl?.trim() ||
        (apiKey ? `https://eth-sepolia.g.alchemy.com/v2/${apiKey}` : "");
      const chainAgnosticUrl =
        (apiKey ? `https://api.g.alchemy.com/v2/${apiKey}` : null) || sepoliaRpcUrl?.trim() || rpcUrl;
      if (!rpcUrl) {
        setStep1Status("Set NEXT_PUBLIC_SEPOLIA_RPC_URL or NEXT_PUBLIC_ALCHEMY_API_KEY in .env and restart dev server.");
        setLoading(null);
        return;
      }
      const transport = alchemy({
        rpcUrl,
        chainAgnosticUrl,
      });
      const signer = new WalletClientSigner(walletClient as never, "wallet");

      const smartWalletClient = createSmartWalletClient({
        transport,
        chain: sepolia,
        signer,
      });

      setStep1Status("Requesting account…");
      const account = await smartWalletClient.requestAccount();
      const saAddress = account.address;
      setClient(smartWalletClient);
      setSmartAccountAddress(saAddress);
      log("Step 1: Smart Account address", saAddress);
      setStep1Status(`Smart Account created: ${saAddress}. Fund via Sepolia faucet if needed.`);
    } catch (e) {
      const err = e as { message?: string };
      console.error("[SessionKeysPoC] Step 1 error", e);
      log("Step 1 error", err);
      setStep1Status("Error: " + (err?.message ?? String(e)));
    } finally {
      setLoading(null);
    }
  }, [eoaAddress, config, switchChainAsync, log]);

  // Button 2: Issue Session Key — ping() + withdraw() on MockVault; native-token allowance for ~2 user ops so 3rd withdraw fails
  const handleIssueSessionKey = useCallback(async () => {
    if (!client || !smartAccountAddress) {
      setStep2Status("Complete Step 1 first (Connect & Create Smart Account).");
      return;
    }
    if (!MOCK_VAULT_ADDRESS || MOCK_VAULT_ADDRESS === "0x") {
      setStep2Status("Set NEXT_PUBLIC_MOCK_VAULT_ADDRESS and deploy MockVault.");
      return;
    }
    setLoading("session");
    setStep2Status("");
    setWithdrawalCount(0);
    try {
      const { LocalAccountSigner } = await import("@aa-sdk/core");

      const sessionKey = LocalAccountSigner.generatePrivateKeySigner();
      setSessionKeySigner(sessionKey);

      const pingAbiItem = getAbiItem({ abi: MOCK_VAULT_ABI, name: "ping" });
      const withdrawAbiItem = getAbiItem({ abi: MOCK_VAULT_ABI, name: "withdraw" });
      const withdrawToAbiItem = getAbiItem({ abi: MOCK_VAULT_ABI, name: "withdrawTo" });
      const pingSelector = (pingAbiItem ? getFunctionSelector(pingAbiItem) : "0x5c36b186") as `0x${string}`;
      const withdrawSelector = (withdrawAbiItem ? getFunctionSelector(withdrawAbiItem) : "0x2e1a7d4d") as `0x${string}`;
      const withdrawToSelector = (withdrawToAbiItem ? getFunctionSelector(withdrawToAbiItem) : "0x00") as `0x${string}`;

      // Allowance ~0.005 ETH so gas for ~2 user ops exhausts it; after 2 withdrawals the session effectively expires for more spends
      const allowanceForTwoOps = 5000000000000000n; // 0.005 ETH in wei
      log("Step 2: Granting ping() + withdraw() + withdrawTo() on MockVault and native-token allowance", {
        pingSelector,
        withdrawSelector,
        withdrawToSelector,
        allowance: allowanceForTwoOps.toString(),
      });

      const result = await client.grantPermissions({
        account: smartAccountAddress as `0x${string}`,
        expirySec: Math.floor(Date.now() / 1000) + 60 * 60 * 24,
        key: {
          publicKey: (await sessionKey.getAddress()) as `0x${string}`,
          type: "secp256k1",
        },
        permissions: [
          {
            type: "functions-on-contract",
            data: {
              address: MOCK_VAULT_ADDRESS,
              functions: [pingSelector, withdrawSelector, ...(withdrawToSelector !== "0x00" ? [withdrawToSelector] : [])],
            },
          },
          {
            type: "native-token-transfer",
            data: {
              allowance: toHex(allowanceForTwoOps),
            },
          },
        ],
      });

      setPermissions(result);
      const skAddress = (await sessionKey.getAddress()) as string;
      setSessionKeyAddress(skAddress);
      log("Step 2: Session key issued. Result:", result, "sessionKeyAddress:", skAddress);
      setStep2Status("Session key issued. Limits apply per session key — issue a new key to get fresh limits.");
    } catch (e) {
      const err = e as { message?: string };
      log("Step 2 error", err);
      setStep2Status("Error: " + (err?.message ?? String(e)));
    } finally {
      setLoading(null);
    }
  }, [client, smartAccountAddress, log]);

  // Button 3: Test Ping (Authorized)
  const handleTestPing = useCallback(async () => {
    if (!client || !smartAccountAddress || !sessionKeySigner || !permissions) {
      setPingStatus("Complete Steps 1 and 2 first.");
      return;
    }
    if (!MOCK_VAULT_ADDRESS) {
      setPingStatus("NEXT_PUBLIC_MOCK_VAULT_ADDRESS not set.");
      return;
    }
    setLoading("ping");
    setPingStatus("");
    try {
      const pingData = encodeFunctionData({
        abi: MOCK_VAULT_ABI,
        functionName: "ping",
      });
      log("Step 3: Preparing and sending ping() via session key");

      const preparedCalls = await client.prepareCalls({
        calls: [{ to: MOCK_VAULT_ADDRESS, data: pingData }],
        from: smartAccountAddress as `0x${string}`,
        capabilities: { permissions },
      });

      // Must sign with the session key (not the owner); otherwise validateUserOp reverts with AA23
      const { signPreparedCalls } = await import("@account-kit/wallet-client");
      const signedCalls = await signPreparedCalls(sessionKeySigner, preparedCalls);
      // Pass capabilities.permissions so the bundler treats this as a session-key user op
      const result = await client.sendPreparedCalls({
        ...signedCalls,
        capabilities: { permissions },
      });

      console.log("[SessionKeysPoC] Step 3 — Authorized ping() sent. Result:", result);
      setPingStatus(`Success. Call id: ${result.id ?? "—"}. Check console for details.`);
    } catch (e) {
      const err = e as {
        message?: string;
        details?: string;
        cause?: { message?: string; code?: number; data?: unknown };
        code?: number;
        data?: unknown;
      };
      const serverMessage =
        err?.details ??
        (typeof err?.cause === "object" && err?.cause && "message" in err.cause
          ? String((err.cause as { message?: string }).message)
          : undefined) ??
        err?.message;
      console.error("[SessionKeysPoC] Step 3 (ping) full error:", e);
      if (err?.code != null) console.error("[SessionKeysPoC] Error code:", err.code);
      if (err?.data != null) console.error("[SessionKeysPoC] Error data:", err.data);
      log("Step 3 (ping) error", err);
      const msg = err?.message ?? String(e);
      const details = serverMessage ?? msg;
      const fullText = [msg, details].filter(Boolean).join(" ");
      const isInsufficientBalance =
        /sender balance.*is 0|must be at least.*to pay/i.test(fullText) ||
        /insufficient.*balance|not enough.*eth/i.test(fullText);
      const isAA23 = /AA23 reverted/i.test(fullText);
      const isGenericError = /missing or invalid parameters|internal error was received/i.test(msg);
      const isAlchemyRpcFailed =
        /RPC Request failed/i.test(fullText) && /api\.g\.alchemy\.com/i.test(fullText);
      const urlHasKey = /api\.g\.alchemy\.com\/v2\/[^/\s"']+/.test(fullText);
      const safeDetails = details.replace(/\/v2\/[A-Za-z0-9_-]+/g, "/v2/***");
      if (isInsufficientBalance && smartAccountAddress) {
        setPingStatus(
          `Smart account has no ETH for gas. Send a small amount of Sepolia ETH to ${smartAccountAddress} (e.g. via the Sepolia Faucet link above), then try again.`
        );
      } else if (isAA23) {
        setPingStatus(
          "Ping failed: AA23 (signature validation reverted). Ensure you sign with the session key and pass capabilities.permissions when sending. If this persists, try Disconnect → Step 1 → Step 2 → Test Ping again."
        );
      } else if (isAlchemyRpcFailed) {
        const serverHint =
          serverMessage && serverMessage.length > 10
            ? ` Server: ${safeDetails.slice(0, 150)}${safeDetails.length > 150 ? "…" : ""}`
            : "";
        setPingStatus(
          urlHasKey
            ? `Ping failed (Alchemy).${serverHint} Check console for full error.`
            : `Ping failed (Alchemy RPC): ${safeDetails.slice(0, 100)}${safeDetails.length > 100 ? "…" : ""}. Set NEXT_PUBLIC_SEPOLIA_RPC_URL in .env to full URL with key, restart dev server, then Disconnect → Step 1 → Step 2 → Test Ping.`
        );
      } else if (isGenericError) {
        setPingStatus(
          `Ping failed. If you already funded the smart account, wait a minute and retry. Details: ${details.slice(0, 200)}${details.length > 200 ? "…" : ""}`
        );
      } else {
        setPingStatus("Error: " + msg);
      }
    } finally {
      setLoading(null);
    }
  }, [client, smartAccountAddress, sessionKeySigner, permissions, log]);

  // Button 4: Test Withdraw (Authorized, max 2) — first 2 succeed, 3rd should fail (allowance exhausted)
  const handleTestWithdraw = useCallback(async () => {
    if (!client || !smartAccountAddress || !sessionKeySigner || !permissions) {
      setWithdrawStatus("Complete Steps 1 and 2 first.");
      return;
    }
    if (!MOCK_VAULT_ADDRESS) {
      setWithdrawStatus("NEXT_PUBLIC_MOCK_VAULT_ADDRESS not set.");
      return;
    }
    let sessionKeyId: `0x${string}`;
    try {
      sessionKeyId = (await sessionKeySigner.getAddress()) as `0x${string}`;
    } catch {
      setWithdrawStatus("Could not get session key address. Re-do Step 2.");
      return;
    }
    setLoading("withdraw");
    setWithdrawStatus("");
    const recipient = withdrawToAddress?.trim();
    const useWithdrawTo = /^0x[a-fA-F0-9]{40}$/.test(recipient);
    const amountStr = withdrawAmountWei?.trim() || "1";
    let amountWei: bigint;
    try {
      amountWei = BigInt(amountStr);
      if (amountWei <= 0n) throw new Error("Amount must be positive");
    } catch (_) {
      setWithdrawStatus("Enter a valid amount in wei (positive integer).");
      setLoading(null);
      return;
    }
    try {
      // Pre-check: ensure this vault has balance for the smart account (avoids generic "execution reverted")
      const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || (process.env.NEXT_PUBLIC_ALCHEMY_API_KEY ? `https://eth-sepolia.g.alchemy.com/v2/${process.env.NEXT_PUBLIC_ALCHEMY_API_KEY}` : "");
      if (rpcUrl) {
        const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
        const balance = await publicClient.readContract({
          address: MOCK_VAULT_ADDRESS,
          abi: MOCK_VAULT_ABI,
          functionName: "balances",
          args: [ETH_TOKEN as `0x${string}`, smartAccountAddress as `0x${string}`],
        });
        if (balance < amountWei) {
          setWithdrawStatus(`This vault has insufficient balance for your smart account (${balance} wei). You requested ${amountWei} wei. Do Step 3b or reduce the amount.`);
          setLoading(null);
          return;
        }
      }
      // if (withdrawalCountEth >= maxWithdrawalsEth) {
      //   setWithdrawStatus(`This session key has reached its withdrawal count limit (${maxWithdrawalsEth}). Issue a new session key (Step 2) for fresh limits.`);
      //   setLoading(null);
      //   return;
      // }
      // if (withdrawalLimitEth != null && withdrawalLimitEth > 0n && totalWithdrawnEth != null && totalWithdrawnEth + amountWei > withdrawalLimitEth) {
      //   const remaining = withdrawalLimitEth - totalWithdrawnEth;
      //   setWithdrawStatus(`Max total withdrawal (${withdrawalLimitEth} wei) for this session key would be exceeded. You have already withdrawn ${totalWithdrawnEth} wei; you can withdraw at most ${remaining} wei more.`);
      //   setLoading(null);
      //   return;
      // }
      const withdrawData = encodeFunctionData({
        abi: MOCK_VAULT_ABI,
        functionName: useWithdrawTo ? "withdrawTo" : "withdraw",
        args: useWithdrawTo ? [amountWei, recipient as `0x${string}`, sessionKeyId] : [amountWei, sessionKeyId],
      });
      log("Step 4: Attempting " + (useWithdrawTo ? "withdrawTo(" + amountWei + ", " + recipient + ")" : "withdraw(" + amountWei + ")") + " via session key");

      const preparedCalls = await client.prepareCalls({
        calls: [{ to: MOCK_VAULT_ADDRESS, data: withdrawData }],
        from: smartAccountAddress as `0x${string}`,
        capabilities: { permissions },
      });

      const { signPreparedCalls } = await import("@account-kit/wallet-client");
      const signedCalls = await signPreparedCalls(sessionKeySigner, preparedCalls);
      const result = await client.sendPreparedCalls({
        ...signedCalls,
        capabilities: { permissions },
      });

      setVaultBalanceWei((p) => (p === null ? null : p - amountWei));
      setTotalWithdrawnEth((p) => (p === null ? null : p + amountWei));
      setWithdrawalCountEth((c) => c + 1);
      setWithdrawalCount((c) => {
        const next = c + 1;
        const statusMsg =
          next < maxWithdrawalsEth
            ? `Withdrew ${amountWei} wei. ${next}/${maxWithdrawalsEth} — Call id: ${result.id ?? "—"}. You can do ${maxWithdrawalsEth - next} more.`
            : next === maxWithdrawalsEth
              ? `Withdrew ${amountWei} wei. ${maxWithdrawalsEth}/${maxWithdrawalsEth} — Call id: ${result.id ?? "—"}. Limit reached.`
              : `Withdrew ${amountWei} wei (over limit ${maxWithdrawalsEth}). Call id: ${result.id ?? "—"}.`;
        setWithdrawStatus(statusMsg);
        return next;
      });
    } catch (e) {
      const err = e as { message?: string; details?: string; shortMessage?: string; cause?: { message?: string; details?: string }; walk?: () => Iterable<{ message?: string; details?: string }> };
      const reason = err?.shortMessage ?? err?.message ?? err?.details ?? "";
      const causeMsg = typeof err?.cause === "object" && err?.cause && "message" in err.cause ? String((err.cause as { message?: string }).message) : "";
      const causeDetails = typeof err?.cause === "object" && err?.cause && "details" in err.cause ? String((err.cause as { details?: string }).details) : "";
      const walkMessages: string[] = [];
      try {
        if (typeof (e as { walk?: () => Iterable<unknown> }).walk === "function") {
          for (const x of (e as { walk: () => Iterable<{ message?: string }> }).walk()) {
            if (x?.message) walkMessages.push(String(x.message));
          }
        }
      } catch (_) {}
      let nested: unknown = err?.cause;
      for (let i = 0; i < 3 && nested && typeof nested === "object"; i++) {
        const obj = nested as { details?: string; message?: string; cause?: unknown };
        if (obj.details) walkMessages.push(String(obj.details));
        if (obj.message) walkMessages.push(String(obj.message));
        nested = obj.cause;
      }
      const fullErrorText = [reason, causeMsg, causeDetails, ...walkMessages, String(e)].filter(Boolean).join(" ");
      console.log("[SessionKeysPoC] Step 4 — Withdraw error:", fullErrorText.slice(0, 300), e);
      const isVaultInsufficientBalance = /MockVault: insufficient balance|InsufficientBalance|insufficient balance/i.test(fullErrorText);
      const isWithdrawalLimitReached = /MockVault: withdrawal limit reached|withdrawal limit reached|WithdrawalCountLimitReached|WithdrawalAmountLimitReached/i.test(fullErrorText);
      const isTransferFailed = /TransferFailed|transfer failed/i.test(fullErrorText);
      const isExecutionReverted = /execution reverted/i.test(fullErrorText);
      const isAllowanceExceeded =
        /allowance|exceeded|insufficient.*spend|native.*limit/i.test(fullErrorText) || /AA23/i.test(fullErrorText);
      if (isVaultInsufficientBalance) {
        setWithdrawStatus("MockVault: insufficient balance. Do Step 3b and wait until you see \"Deposit confirmed\" before Step 4, then try again.");
      } else if (isWithdrawalLimitReached) {
        setWithdrawStatus(`MockVault: withdrawal limit reached (${maxWithdrawalsEth} per account or total amount limit). No more withdrawals for this account.`);
      } else if (isTransferFailed) {
        setWithdrawStatus("Vault could not send ETH to your smart account (transfer failed). Some smart accounts reject plain ETH transfers; try withdrawing to an EOA or check account receive() behavior.");
      } else if (isExecutionReverted) {
        const maxTotalHint = withdrawalLimitEth != null && withdrawalLimitEth > 0n && totalWithdrawnEth != null
          ? ` Or you've already used your max total withdrawal (${withdrawalLimitEth} wei); you have withdrawn ${totalWithdrawnEth} wei.`
          : "";
        setWithdrawStatus(
          useWithdrawTo
            ? "Withdraw reverted. The vault may be an old deployment without withdrawTo() — redeploy and set .env. Or you may have hit the max total withdrawal limit." + maxTotalHint
            : "Withdraw reverted. Possible causes: (1) No balance — do Step 3b. (2) Withdrawal count or max total limit reached. (3) Vault could not send ETH." + maxTotalHint
        );
      } else {
        const displayErr = fullErrorText.slice(0, 280) || reason.slice(0, 200) || "Unknown error";
        setWithdrawStatus(
          isAllowanceExceeded
            ? `Session expired for withdrawals (allowance used after ${maxWithdrawalsEth}). ${withdrawalCount}/${maxWithdrawalsEth} succeeded. Error: ${displayErr.slice(0, 120)}`
            : `Withdraw failed: ${displayErr}`
        );
      }
    } finally {
      setLoading(null);
    }
  }, [client, smartAccountAddress, sessionKeySigner, permissions, withdrawalCount, maxWithdrawalsEth, withdrawToAddress, withdrawAmountWei, withdrawalLimitEth, totalWithdrawnEth, log]);

  // Fund vault: smart account deposits a small amount so it has balance to withdraw
  const handleDepositToVault = useCallback(async () => {
    if (!client || !smartAccountAddress) {
      setDepositVaultStatus("Complete Step 1 first.");
      return;
    }
    if (!MOCK_VAULT_ADDRESS) {
      setDepositVaultStatus("NEXT_PUBLIC_MOCK_VAULT_ADDRESS not set.");
      return;
    }
    setLoading("deposit");
    setDepositVaultStatus("");
    try {
      const depositData = encodeFunctionData({
        abi: MOCK_VAULT_ABI,
        functionName: "deposit",
      });
      const preparedCalls = await client.prepareCalls({
        calls: [{ to: MOCK_VAULT_ADDRESS, data: depositData, value: toHex(DEPOSIT_AMOUNT_WEI) }],
        from: smartAccountAddress as `0x${string}`,
      });
      const signedCalls = await client.signPreparedCalls(preparedCalls);
      const result = await client.sendPreparedCalls(signedCalls);
      setDepositVaultStatus(`Deposit submitted. Call id: ${result.id ?? "—"}. Waiting for on-chain confirmation…`);
      // Wait for vault balance to appear on-chain (bundler simulates against chain state)
      const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || (process.env.NEXT_PUBLIC_ALCHEMY_API_KEY ? `https://eth-sepolia.g.alchemy.com/v2/${process.env.NEXT_PUBLIC_ALCHEMY_API_KEY}` : "");
      if (rpcUrl) {
        const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2000));
          const balance = await publicClient.readContract({
            address: MOCK_VAULT_ADDRESS,
            abi: MOCK_VAULT_ABI,
            functionName: "balances",
            args: [ETH_TOKEN as `0x${string}`, smartAccountAddress as `0x${string}`],
          });
          if (balance >= DEPOSIT_AMOUNT_WEI) {
            setVaultBalanceWei(balance);
            setDepositVaultStatus(`Deposit confirmed. You can now withdraw (up to ${maxWithdrawalsEth}×).`);
            break;
          }
          setDepositVaultStatus(`Deposit submitted. Waiting for confirmation… (balance: ${balance} wei)`);
        }
        if (Date.now() >= deadline) {
          setDepositVaultStatus("Deposit may still be pending. Wait a minute and refresh the page, or try Step 4.");
        }
      } else {
        setVaultBalanceWei((p) => (p ?? 0n) + DEPOSIT_AMOUNT_WEI);
        setDepositVaultStatus(`Deposited 0.0001 ETH. Wait 10–15 s for confirmation, then try Step 4.`);
      }
    } catch (e) {
      const err = e as { message?: string };
      setDepositVaultStatus("Error: " + (err?.message ?? String(e)));
    } finally {
      setLoading(null);
    }
  }, [client, smartAccountAddress]);

  // Admin: set per-token withdrawal limits (only vault owner)
  const [adminMaxWithdrawals, setAdminMaxWithdrawals] = useState<string>("2");
  const [adminMaxTotalWei, setAdminMaxTotalWei] = useState<string>("0");
  const handleSetTokenLimits = useCallback(async () => {
    if (!eoaAddress || !vaultOwner || eoaAddress.toLowerCase() !== vaultOwner.toLowerCase()) {
      setSetLimitsStatus("Only the vault owner can set limits.");
      return;
    }
    if (!MOCK_VAULT_ADDRESS || MOCK_VAULT_ADDRESS === "0x") {
      setSetLimitsStatus("Vault address not set.");
      return;
    }
    const maxW = BigInt(adminMaxWithdrawals || "0");
    const maxTotal = BigInt(adminMaxTotalWei || "0");
    setLoading("setLimits");
    setSetLimitsStatus("");
    try {
      const { sepolia: sep } = await import("@account-kit/infra");
      await switchChainAsync({ chainId: sep.id });
      const walletClient = await getWalletClient(config, { chainId: sep.id });
      if (!walletClient?.account) {
        setSetLimitsStatus("Connect wallet and try again.");
        return;
      }
      const hash = await (walletClient as { writeContract: (args: unknown) => Promise<`0x${string}`> }).writeContract({
        address: MOCK_VAULT_ADDRESS,
        abi: MOCK_VAULT_ABI,
        functionName: "setTokenLimits",
        args: [ETH_TOKEN as `0x${string}`, maxW, maxTotal],
      });
      setSetLimitsStatus(`Limits set. Tx: ${hash.slice(0, 10)}…`);
      setRefreshBalanceTrigger((t) => t + 1);
    } catch (e) {
      const err = e as { message?: string };
      setSetLimitsStatus("Error: " + (err?.message ?? String(e)));
    } finally {
      setLoading(null);
    }
  }, [eoaAddress, vaultOwner, adminMaxWithdrawals, adminMaxTotalWei, config]);

  return (
    <main style={{ padding: 32, maxWidth: 640, margin: "0 auto" }}>
      <h1 style={{ marginBottom: 8 }}>Session Keys Demo (Alchemy Account Kit + Sepolia)</h1>
      <p style={{ color: "#94a3b8", marginBottom: 24 }}>
        Session key: <code>ping()</code> + <code>withdraw()</code> / <code>withdrawTo()</code> on MockVault.
        Withdrawal limits (count and max total) apply <strong>per session key</strong> — issue a new key (Step 2) to get fresh limits.
      </p>

      {!isConnected ? (
        <section style={{ marginBottom: 24 }}>
          <button
            type="button"
            onClick={() => connect({ connector: connectors[0] })}
            style={{
              padding: "10px 20px",
              background: "#3b82f6",
              color: "#fff",
              border: "none",
              borderRadius: 8,
            }}
          >
            Connect Wallet
          </button>
        </section>
      ) : (
        <>
          <p style={{ marginBottom: 16 }}>
            <strong>EOA:</strong> {eoaAddress}
            <button
              type="button"
              onClick={() => disconnect()}
              style={{
                marginLeft: 12,
                padding: "4px 12px",
                fontSize: 12,
                background: "#475569",
                color: "#fff",
                border: "none",
                borderRadius: 6,
              }}
            >
              Disconnect
            </button>
          </p>

          <section style={{ marginBottom: 24, padding: 16, background: "#1e293b", borderRadius: 12 }}>
            <h2 style={{ marginBottom: 12, fontSize: 18 }}>1. Connect & Create Smart Account</h2>
            <button
              type="button"
              onClick={handleConnectAndCreateAccount}
              disabled={loading !== null}
              style={{
                padding: "10px 20px",
                background: loading === "step1" ? "#64748b" : "#0ea5e9",
                color: "#fff",
                border: "none",
                borderRadius: 8,
                marginRight: 8,
              }}
            >
              {loading === "step1" ? "Creating…" : "Connect & Create Smart Account"}
            </button>
            <a
              href="https://sepoliafaucet.com/"
              target="_blank"
              rel="noopener noreferrer"
              style={{ marginLeft: 8 }}
            >
              Sepolia Faucet
            </a>
            {smartAccountAddress && (
              <p style={{ marginTop: 12, wordBreak: "break-all" }}>
                Smart Account: {smartAccountAddress}
              </p>
            )}
            {step1Status && <p style={{ marginTop: 8, color: "#94a3b8" }}>{step1Status}</p>}
          </section>

          <section style={{ marginBottom: 24, padding: 16, background: "#1e293b", borderRadius: 12 }}>
            <h2 style={{ marginBottom: 12, fontSize: 18 }}>2. Issue Session Key</h2>
            <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
              <code>functions-on-contract</code>: <code>ping()</code> + <code>withdraw()</code> + <code>withdrawTo()</code> on
              MockVault. Limits are <strong>per session key</strong>; each new key gets fresh count and max total.
            </p>
            <button
              type="button"
              onClick={handleIssueSessionKey}
              disabled={loading !== null}
              style={{
                padding: "10px 20px",
                background: "#8b5cf6",
                color: "#fff",
                border: "none",
                borderRadius: 8,
              }}
            >
              Issue Session Key
            </button>
            {step2Status && <p style={{ marginTop: 8, color: "#94a3b8" }}>{step2Status}</p>}
          </section>

          <section style={{ marginBottom: 24, padding: 16, background: "#1e293b", borderRadius: 12 }}>
            <h2 style={{ marginBottom: 12, fontSize: 18 }}>3. Test Ping (Authorized)</h2>
            <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
              Smart account needs a small amount of Sepolia ETH for gas. Use the Sepolia Faucet above if needed.
            </p>
            <button
              type="button"
              onClick={handleTestPing}
              disabled={loading !== null}
              style={{
                padding: "10px 20px",
                background: "#22c55e",
                color: "#fff",
                border: "none",
                borderRadius: 8,
              }}
            >
              Test Ping (Authorized)
            </button>
            {pingStatus && <p style={{ marginTop: 8, color: "#86efac" }}>{pingStatus}</p>}
          </section>

          <section style={{ marginBottom: 24, padding: 16, background: "#1e293b", borderRadius: 12 }}>
            <h2 style={{ marginBottom: 12, fontSize: 18 }}>3b. Fund vault (deposit from smart account)</h2>
            <p style={{ marginBottom: 8, fontSize: 14, color: "#fbbf24", fontWeight: 600 }}>
              Vault balance is per-address. Only deposits made by the smart account count for withdrawals. Sending ETH from your EOA or another address does not credit the smart account.
            </p>
            {smartAccountAddress && vaultBalanceWei !== null && (
              <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
                Your smart account&apos;s vault balance: <strong>{vaultBalanceWei.toString()} wei</strong>
                <button type="button" onClick={() => setRefreshBalanceTrigger((t) => t + 1)} style={{ marginLeft: 8, padding: "2px 8px", fontSize: 12, background: "#334155", color: "#94a3b8", border: "none", borderRadius: 4 }}>Refresh</button>
                {vaultBalanceWei === 0n && " — Use the button below to deposit from the smart account."}
              </p>
            )}
            <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
              Deposit 0.0001 ETH from the smart account to MockVault. Wait until you see &quot;Deposit confirmed&quot; before Step 4.
            </p>
            <button
              type="button"
              onClick={handleDepositToVault}
              disabled={loading !== null}
              style={{
                padding: "10px 20px",
                background: loading === "deposit" ? "#64748b" : "#0ea5e9",
                color: "#fff",
                border: "none",
                borderRadius: 8,
              }}
            >
              {loading === "deposit" ? "Depositing…" : "Deposit 0.0001 ETH to vault"}
            </button>
            {depositVaultStatus && <p style={{ marginTop: 8, color: "#94a3b8" }}>{depositVaultStatus}</p>}
          </section>

          <section style={{ marginBottom: 24, padding: 16, background: "#1e293b", borderRadius: 12 }}>
            <h2 style={{ marginBottom: 12, fontSize: 18 }}>4. Test Withdraw (Authorized, max {maxWithdrawalsEth})</h2>
            <p style={{ marginBottom: 8, fontSize: 14, color: "#fbbf24", fontWeight: 600 }}>
              Required: Do Step 3b (Deposit 0.0001 ETH to vault) first. Otherwise you will see &quot;MockVault: insufficient balance&quot;.
            </p>
            {smartAccountAddress && vaultBalanceWei !== null && (
              <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
                Your smart account&apos;s vault balance: <strong>{vaultBalanceWei.toString()} wei</strong>
                {vaultBalanceWei < 1n && " — Do Step 3b first to fund this vault."}
              </p>
            )}
            <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
              Withdraw any amount (wei) from MockVault via session key. First {maxWithdrawalsEth} withdrawals succeed; then on-chain limit applies.
            </p>
            <p style={{ marginBottom: 8, fontSize: 14, fontWeight: 600 }}>
              Withdrawals used (this session key): {Math.min(withdrawalCountEth, maxWithdrawalsEth)}/{maxWithdrawalsEth}{withdrawalLimitEth != null && withdrawalLimitEth > 0n ? ` · Max total: ${withdrawalLimitEth} wei` : ""}{withdrawalCountEth > maxWithdrawalsEth ? ` (+${withdrawalCountEth - maxWithdrawalsEth} over limit)` : ""}
            </p>
            {withdrawalLimitEth != null && withdrawalLimitEth > 0n && totalWithdrawnEth !== null && (
              <p style={{ marginBottom: 8, fontSize: 14, color: totalWithdrawnEth >= withdrawalLimitEth ? "#fbbf24" : "#94a3b8" }}>
                Total withdrawn (this session key): <strong>{totalWithdrawnEth.toString()} / {withdrawalLimitEth.toString()} wei</strong>
                {totalWithdrawnEth >= withdrawalLimitEth && " — Max total reached for this key; issue a new session key (Step 2) for fresh limits."}
              </p>
            )}
            <label style={{ display: "block", marginBottom: 8, fontSize: 14 }}>
              Amount (wei):{" "}
              <input
                type="text"
                value={withdrawAmountWei}
                onChange={(e) => setWithdrawAmountWei(e.target.value)}
                placeholder="1"
                style={{ width: 160, padding: 8, marginLeft: 4 }}
              />
            </label>
            <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
              If withdraw reverts, your smart account may not accept ETH. Send to your EOA instead:
            </p>
            <label style={{ display: "block", marginBottom: 8, fontSize: 14 }}>
              Withdraw to (optional, 0x…):{" "}
              <input
                type="text"
                value={withdrawToAddress}
                onChange={(e) => setWithdrawToAddress(e.target.value)}
                placeholder={eoaAddress || "0x… your EOA address"}
                style={{ width: "100%", maxWidth: 420, padding: 8, marginTop: 4 }}
              />
            </label>
            <button
              type="button"
              onClick={handleTestWithdraw}
              disabled={loading !== null}
              style={{
                padding: "10px 20px",
                background: "#22c55e",
                color: "#fff",
                border: "none",
                borderRadius: 8,
              }}
            >
              Withdraw {withdrawAmountWei.trim() || "1"} wei
            </button>
            {withdrawStatus && (
              <p style={{ marginTop: 8, color: "#fca5a5", wordBreak: "break-word" }}>
                {withdrawStatus}
              </p>
            )}
          </section>

          {vaultOwner && (
            <section style={{ marginBottom: 24, padding: 16, background: "#0f172a", borderRadius: 12, border: "1px solid #334155" }}>
              <h2 style={{ marginBottom: 12, fontSize: 18 }}>Token limits (admin)</h2>
              <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
                ETH limits: max <strong>{maxWithdrawalsEth}</strong> withdrawals per account
                {withdrawalLimitEth != null && withdrawalLimitEth > 0n ? `, max total <strong>${withdrawalLimitEth.toString()}</strong> wei` : ", no total amount limit"}.
              </p>
              {eoaAddress?.toLowerCase() === vaultOwner.toLowerCase() ? (
                <>
                  <p style={{ marginBottom: 8, fontSize: 14, color: "#94a3b8" }}>
                    Set new limits for ETH (address 0x0). Max total 0 = no limit.
                  </p>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
                    <label style={{ fontSize: 14 }}>
                      Max withdrawals: <input type="number" min={0} value={adminMaxWithdrawals} onChange={(e) => setAdminMaxWithdrawals(e.target.value)} style={{ width: 64, padding: 4, marginLeft: 4 }} />
                    </label>
                    <label style={{ fontSize: 14 }}>
                      Max total wei (0=no limit): <input type="text" value={adminMaxTotalWei} onChange={(e) => setAdminMaxTotalWei(e.target.value)} placeholder="0" style={{ width: 120, padding: 4, marginLeft: 4 }} />
                    </label>
                    <button type="button" onClick={handleSetTokenLimits} disabled={loading !== null} style={{ padding: "8px 16px", background: "#7c3aed", color: "#fff", border: "none", borderRadius: 8 }}>
                      {loading === "setLimits" ? "Setting…" : "Set ETH limits"}
                    </button>
                  </div>
                  {setLimitsStatus && <p style={{ marginTop: 8, fontSize: 14, color: "#94a3b8" }}>{setLimitsStatus}</p>}
                </>
              ) : (
                <p style={{ fontSize: 14, color: "#64748b" }}>Connect as vault owner to change limits.</p>
              )}
            </section>
          )}

          <p style={{ fontSize: 12, color: "#64748b" }}>
            Bundler and API keys from .env.local. Console has UserOp/call details.
          </p>
        </>
      )}
    </main>
  );
}
