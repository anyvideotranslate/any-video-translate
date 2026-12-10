import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/react";
import { useApi } from "@/lib/api";
import { isActive, type Job, type Lang } from "@/lib/jobs";
import { failedReadRecoveryInterval } from "@/lib/service-recovery";

export function useLibrary() {
  const { api } = useApi();
  const { userId } = useAuth();
  return useQuery({
    queryKey: ["library", userId],
    queryFn: () => api<{ jobs: Job[] }>("/api/web/library").then((r) => r.jobs),
    refetchInterval: (q) => (q.state.data?.some(isActive) ? 5000 : false),
    enabled: !!userId,
  });
}
export function useLanguages() {
  const { userId } = useAuth();
  const { api } = useApi();
  return useQuery({
    queryKey: ["languages", userId],
    queryFn: async () => (await api<{ languages: Lang[] }>("/api/languages")).languages,
    staleTime: 60_000,
    refetchInterval: failedReadRecoveryInterval,
  });
}
