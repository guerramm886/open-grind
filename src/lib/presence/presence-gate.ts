import {
	getPreferences,
	preferencesLoaded,
	preferencesSnapshot,
} from "$lib/app-data/preferences.svelte";
import { pushDeeplinkAhead } from "$lib/push/opening-deeplink";

export function staysOnline(): boolean {
	return (
		preferencesLoaded() &&
		preferencesSnapshot().stayOnline &&
		!preferencesSnapshot().invisible
	);
}

/**
 * Modo invisible, for code that must not show you online. Waits for the
 * saved preferences, so nothing slips out while the app is starting.
 * If they can't be read, it plays safe and counts as invisible only when
 * that was the last known choice.
 */
export async function isInvisible(): Promise<boolean> {
	try {
		return (await getPreferences()).invisible;
	} catch {
		return preferencesSnapshot().invisible;
	}
}

/** Same, right now (false until the preferences are loaded). */
export function invisibleNow(): boolean {
	return preferencesLoaded() && preferencesSnapshot().invisible;
}

export class InvisibleModeError extends Error {
	constructor() {
		super("Modo invisible: esto te pondría online.");
		this.name = "InvisibleModeError";
	}
}

export async function showsOnReturn({
	viewActive,
}: {
	viewActive: boolean;
}): Promise<boolean> {
	return viewActive && !(await pushDeeplinkAhead());
}
