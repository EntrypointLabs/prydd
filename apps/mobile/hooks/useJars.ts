import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { useUserId } from "@/hooks/useUserId";
import { apiClient } from "@/utils/apiClient";
import { SEED_DEMO, seedJar, seedJars } from "@/utils/devSeed";
import type { JarInput } from "@/utils/jars";

export function useJars() {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  return useQuery({
    queryKey: ["jars", userId],
    queryFn: () => (SEED_DEMO ? seedJars() : apiClient.getJars()),
    enabled: !!isAuthenticated,
    staleTime: 15_000,
  });
}

export function useJar(id: string | undefined) {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  return useQuery({
    queryKey: ["jars", userId, id],
    queryFn: () => (SEED_DEMO ? seedJar(id!) : apiClient.getJar(id!)),
    enabled: !!isAuthenticated && !!id,
    staleTime: 10_000,
  });
}

function useJarChange<T, R>(change: (input: T) => Promise<R>) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => queries.invalidateQueries({ queryKey: ["jars"] }),
  });
}

export const useCreateJar = () =>
  useJarChange((input: JarInput) => apiClient.createJar(input));
export const useUpdateJar = () =>
  useJarChange(({ id, ...input }: Partial<JarInput> & { id: string }) =>
    apiClient.updateJar(id, input)
  );
export const useCloseJar = () =>
  useJarChange((id: string) => apiClient.closeJar(id));
