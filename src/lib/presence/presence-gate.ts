import {
	getPreferences,
	preferencesLoaded,
	preferencesSnapshot,
} from "$lib/app-data/preferences.svelte";
import { pushDeeplinkAhead } from "$lib/push/opening-deeplink";
import { onlineSession } from "./online-session.svelte";

export function staysOnline(): boolean {
	return (
		preferencesLoaded() &&
		preferencesSnapshot().stayOnline &&
		!invisibleNow()
	);
}

/**
 * Modo invisible ("Abrir siempre invisible"), for code that must not show
 * you online. Every start of the app is invisible until "Usar la
 * cuadrícula" is pressed. Waits for the saved preferences, so nothing slips
 * out while the app is starting. If they can't be read, it plays safe and
 * counts as invisible only when that was the last known choice.
 */
export async function isInvisible(): Promise<boolean> {
	let saved: boolean;
	try {
		saved = (await getPreferences()).invisible;
	} catch {
		saved = preferencesSnapshot().invisible;
	}
	return saved && !onlineSession.on;
}

/** Same, right now (false until the preferences are loaded). */
export function invisibleNow(): boolean {
	return (
		preferencesLoaded() &&
		preferencesSnapshot().invisible &&
		!onlineSession.on
	);
}

/** Online until the app is closed; the next start is invisible again. */
export function goOnlineUntilClosed(): void {
	onlineSession.on = true;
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
