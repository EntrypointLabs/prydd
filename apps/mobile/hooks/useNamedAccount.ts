import {
  mutationOptions,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { useUserId } from "@/hooks/useUserId";
import { apiClient } from "@/utils/apiClient";

type UserId = ReturnType<typeof useUserId>;

// Kept per person, so a save that finishes after its owner signs out can't
// reach whoever signs in next.
const namedAccountKey = (userId: UserId) => ["fiat", "named-account", userId];
const openKey = (userId: UserId) => ["open-named-account", userId];
const autoConvertKey = (userId: UserId) => ["set-auto-convert", userId];
const convertKey = (userId: UserId) => ["convert-named-account", userId];

const OPENING_POLL_MS = 4_000;
const WATCHING_POLL_MS = 15_000;

/** `watching` keeps an open account fresh while it is on screen, so a payment shows up by itself. */
export function useNamedAccount({
  watching = false,
}: { watching?: boolean } = {}) {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  return useQuery({
    queryKey: namedAccountKey(userId),
    queryFn: () => apiClient.namedAccount(),
    enabled: isAuthenticated === true,
    staleTime: WATCHING_POLL_MS,
    refetchInterval: (query) => {
      const account = query.state.data?.account;
      if (account?.status === "opening") return OPENING_POLL_MS;
      return watching && account ? WATCHING_POLL_MS : false;
    },
  });
}

export function useOpenNamedAccount() {
  const queryClient = useQueryClient();
  const userId = useUserId();
  const queryKey = namedAccountKey(userId);
  return useMutation({
    mutationKey: openKey(userId),
    mutationFn: (autoConvert: boolean) =>
      apiClient.openNamedAccount(autoConvert),
    onSuccess: (view) => queryClient.setQueryData(queryKey, view),
    // A failed open can still leave the account opening on the server.
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
}

/** The latest attempt to open one, wherever in the app it was started. */
export function useNamedAccountOpening(): {
  pending: boolean;
  error: Error | null;
} {
  const userId = useUserId();
  const attempts = useMutationState({
    filters: { mutationKey: openKey(userId) },
    select: (mutation) => mutation.state,
  });
  const latest = attempts.at(-1);
  return {
    pending: latest?.status === "pending",
    error: latest?.status === "error" ? latest.error : null,
  };
}

/** Queued, so choices reach the server in the order they were made. */
function autoConvertMutation(queryClient: QueryClient, userId: UserId) {
  const queryKey = namedAccountKey(userId);
  return mutationOptions({
    mutationKey: autoConvertKey(userId),
    scope: { id: `set-auto-convert:${userId}` },
    mutationFn: (autoConvert: boolean) =>
      apiClient.setNamedAccountAutoConvert(autoConvert),
    onSuccess: async (view) => {
      // A read that began before the save would put the old choice back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, view);
    },
  });
}

/** `on` is the latest choice still being saved, and otherwise the saved one. */
export function useAutoConvert(saved: boolean) {
  const userId = useUserId();
  const { mutate, error } = useMutation(
    autoConvertMutation(useQueryClient(), userId)
  );
  const saving = useMutationState({
    filters: { mutationKey: autoConvertKey(userId), status: "pending" },
    select: (mutation) => mutation.state.variables as boolean,
  });
  return { on: saving.at(-1) ?? saved, choose: mutate, error };
}

export function useConvertNamedAccount() {
  const queryClient = useQueryClient();
  const userId = useUserId();
  return useMutation({
    mutationKey: convertKey(userId),
    mutationFn: () => apiClient.convertNamedAccount(),
    onSuccess: (view) => {
      queryClient.setQueryData(namedAccountKey(userId), view);
      void queryClient.invalidateQueries({ queryKey: ["balances"] });
    },
  });
}
