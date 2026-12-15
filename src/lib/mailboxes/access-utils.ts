import type { AppDatabase } from "@/db";

/** Mailbox sharing is always on: this installation runs without license checks (see licenses/service.ts). */
export async function isTeamMailboxSharingEnabled(_db: AppDatabase): Promise<boolean> {
	return true;
}
