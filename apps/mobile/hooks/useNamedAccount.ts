import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { apiClient } from "@/utils/apiClient";
import type { NamedAccountView } from "@/utils/named-account";

const NAMED_ACCOUNT_KEY = ["fiat", "named-account"];
const OPEN_KEY = ["open-named-account"];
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

export function useSetAutoConvert() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (autoConvert: boolean) =>
      apiClient.setNamedAccountAutoConvert(autoConvert),
    onMutate: async (autoConvert) => {
      await queryClient.cancelQueries({ queryKey: NAMED_ACCOUNT_KEY });
      const before =
        queryClient.getQueryData<NamedAccountView>(NAMED_ACCOUNT_KEY);
      if (before?.account)
        queryClient.setQueryData<NamedAccountView>(NAMED_ACCOUNT_KEY, {
          ...before,
          account: { ...before.account, autoConvert },
        });
      return { before };
    },
    onSuccess: (view) => queryClient.setQueryData(NAMED_ACCOUNT_KEY, view),
    onError: (_error, _autoConvert, context) =>
      queryClient.setQueryData(NAMED_ACCOUNT_KEY, context?.before),
  });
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
