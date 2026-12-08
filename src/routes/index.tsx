import { createFileRoute, Navigate } from "@tanstack/react-router";
import { clinicLandingPage } from "@/lib/permissions";
import { useMe } from "@/lib/auth";
import { useAppSettings } from "@/lib/settings";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/")({ component: ClinicLanding });

function ClinicLanding() {
  const current = useMe();
  const preferences = useAppSettings(!!current.data);
  if (current.isPending || (current.data && preferences.isPending)) {
    return <div className="p-8"><Skeleton className="h-8 w-48" /></div>;
  }
  if (current.isError) return <Navigate to="/appointments" replace />;
  if (!current.data) return <Navigate to="/login" replace />;
  return <Navigate to={clinicLandingPage(current.data, preferences.data?.hidden_nav) ?? "/appointments"} replace />;
}
