import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { hasPermission, type Me, type Permission } from "@/lib/permissions";

const ClinicAccess = createContext<Me | null>(null);

export function ClinicAccessProvider({ access, children }: { access: Me; children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ClinicAccess.Provider value={access}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ClinicAccess.Provider>
  );
}

export function useClinicAccess() {
  const access = useContext(ClinicAccess);
  if (!access) throw new Error("Clinic access was not loaded");
  return access;
}

export function usePermission(permission: Permission) {
  return hasPermission(useClinicAccess(), permission);
}
