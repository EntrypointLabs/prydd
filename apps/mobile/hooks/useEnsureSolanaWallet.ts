import { useRef } from "react";
import { useEmbeddedSolanaWallet, usePrivy } from "@privy-io/expo";

const POLL_MS = 150;
const TIMEOUT_MS = 15000;

export function useEnsureSolanaWallet() {
  const wallet = useEmbeddedSolanaWallet();
  const { user } = usePrivy();
  const ref = useRef({ userId: user?.id, wallet });
  ref.current = { userId: user?.id, wallet };

  return async function ensureSolanaWalletReady(expectedId: string) {
    const deadline = Date.now() + TIMEOUT_MS;
    let requested = false;
    let failed = false;
    // Passkey signup can resolve before Privy publishes the new user or
    // switches from disconnected to not-created. Observe both on every tick.
    for (;;) {
      const { userId, wallet } = ref.current;
      if (userId === expectedId) {
        const address = wallet.wallets?.[0]?.address;
        if (address) return address;
        if (wallet.status === "not-created" && !requested) {
          requested = true;
          // Auto-creation may win the race. Wait for the linked wallet even
          // after a rejection. Never request an additional wallet.
          void wallet.create().catch(() => {
            failed = true;
          });
        }
      }
      if (Date.now() >= deadline) {
        const state =
          userId === expectedId ? wallet.status : "waiting-for-user";
        throw new Error(
          `Solana wallet unavailable (${state}, requested=${requested}, failed=${failed})`
        );
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  };
}
