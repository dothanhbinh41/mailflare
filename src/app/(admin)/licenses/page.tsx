import { redirect } from "next/navigation";

// This installation runs without license checks (see src/lib/licenses/service.ts), so there is nothing to manage here.
export default function LicensesRedirectPage() {
	redirect("/admin");
}
