import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getLandingPath } from "@/lib/apps/landing";
import { getHomeBranding } from "./home-server-utils";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await getHomeBranding();
  return {
    title: branding.appName,
    icons: { icon: branding.hasCustomIcon ? "/api/branding/icon" : "/icon-96.png" },
  };
}

/**
 * No public landing page: a signed-in account goes to its landing app, everyone else to the sign-in page
 * (which sends a fresh installation on to /setup).
 */
export default async function HomePage() {
  // A session lookup failure must not take the root address down; it counts as signed out.
  const sessionUser = await getCurrentUser(getEnv()).catch(() => null);
  if (sessionUser && !sessionUser.disabled) redirect(await getLandingPath(getEnv(), sessionUser));
  redirect("/login");
}
