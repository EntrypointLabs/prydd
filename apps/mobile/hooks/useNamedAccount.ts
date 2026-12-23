import {
  mutationOptions,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { apiClient } from "@/utils/apiClient";

const NAMED_ACCOUNT_KEY = ["fiat", "named-account"];
const OPEN_KEY = ["open-named-account"];
const AUTO_CONVERT_KEY = ["set-auto-convert"];
const OPENING_POLL_MS = 4_000;
const WATCHING_POLL_MS = 15_000;

/** `watching` keeps an open account fresh while it is on screen, so a payment shows up by itself. */
export function useNamedAccount({
  watching = false,
}: { watching?: boolean } = {}) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: NAMED_ACCOUNT_KEY,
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
  return useMutation({
    mutationKey: OPEN_KEY,
    mutationFn: (autoConvert: boolean) =>
      apiClient.openNamedAccount(autoConvert),
    onSuccess: (view) => queryClient.setQueryData(NAMED_ACCOUNT_KEY, view),
    // A failed open can still leave the account opening on the server.
    onError: () =>
      queryClient.invalidateQueries({ queryKey: NAMED_ACCOUNT_KEY }),
  });
}

/** The latest attempt to open one, wherever in the app it was started. */
export function useNamedAccountOpening(): {
  pending: boolean;
  error: Error | null;
} {
  const attempts = useMutationState({
    filters: { mutationKey: OPEN_KEY },
    select: (mutation) => mutation.state,
  });
  const latest = attempts.at(-1);
  return {
    pending: latest?.status === "pending",
    error: latest?.status === "error" ? latest.error : null,
  };
}

/** Queued, so choices reach the server in the order they were made. */
export function autoConvertMutation(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: AUTO_CONVERT_KEY,
    scope: { id: AUTO_CONVERT_KEY[0] },
    mutationFn: (autoConvert: boolean) =>
      apiClient.setNamedAccountAutoConvert(autoConvert),
    onSuccess: async (view) => {
      // A read that began before the save would put the old choice back.
      await queryClient.cancelQueries({ queryKey: NAMED_ACCOUNT_KEY });
      queryClient.setQueryData(NAMED_ACCOUNT_KEY, view);
    },
  });
}

/** `on` is the latest choice still being saved, and otherwise the saved one. */
export function useAutoConvert(saved: boolean) {
  const { mutate, error } = useMutation(autoConvertMutation(useQueryClient()));
  const saving = useMutationState({
    filters: { mutationKey: AUTO_CONVERT_KEY, status: "pending" },
    select: (mutation) => mutation.state.variables as boolean,
  });
  return { on: saving.at(-1) ?? saved, choose: mutate, error };
}

export function useConvertNamedAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.convertNamedAccount(),
    onSuccess: (view) => {
      queryClient.setQueryData(NAMED_ACCOUNT_KEY, view);
      void queryClient.invalidateQueries({ queryKey: ["balances"] });
    },
  });
}
