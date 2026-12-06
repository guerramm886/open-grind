// A second copy of the settings that must never be lost (crossed people,
// notes, phrases, greeting, sets, presets) in a file of the app's own data
// folder. The webview writes its storage to disk with a delay, so closing the
// app at the wrong moment (or Android stopping it) could lose the last
// changes; this file is written right away. At startup anything the webview
// lost is put back from it, joining both sides, never dropping either.

import { isTauri } from "@tauri-apps/api/core";

import { readAppDataFile, writeAppDataFileAtomic } from "$lib/app-data";
import { CROSSED_KEY, UNDONE_KEY } from "$lib/grid/swipe-decisions.svelte";
import { isWebServer } from "$lib/platform/os";

import {
	keepBoth,
	mergeCrossed,
	reloadChanged,
	SHARED_KEYS,
} from "./shared-settings.svelte";

const EVERY_MS = 2000;
const PATH = "settings-mirror.json";

function current(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const key of SHARED_KEYS()) {
		const value = localStorage.getItem(key);
		if (value !== null) out[key] = value;
	}
	return out;
}

async function readMirror(): Promise<Record<string, string>> {
	try {
		const text = new TextDecoder().decode(await readAppDataFile(PATH));
		const value: unknown = JSON.parse(text);
		if (!value || typeof value !== "object") return {};
		const out: Record<string, string> = {};
		for (const [key, item] of Object.entries(value))
			if (typeof item === "string") out[key] = item;
		return out;
	} catch {
		return {};
	}
}

let last = "";

async function write(): Promise<void> {
	const text = JSON.stringify(current());
	if (text === last) return;
	last = text;
	try {
		await writeAppDataFileAtomic({
			path: PATH,
			content: new TextEncoder().encode(text),
		});
	} catch (error) {
		last = "";
		console.error("[settings-mirror] not written", error);
	}
}

/** Put back what the webview lost, then keep the copy up to date. */
export async function startSettingsMirror(): Promise<void> {
	if (typeof window === "undefined" || !isTauri() || isWebServer()) return;
	const saved = await readMirror();
	const changed: string[] = [];
	const crossed = mergeCrossed(
		{
			crossed: localStorage.getItem(CROSSED_KEY),
			undone: localStorage.getItem(UNDONE_KEY),
		},
		{ crossed: saved[CROSSED_KEY] ?? null, undone: saved[UNDONE_KEY] ?? null },
	);
	for (const [key, value] of [
		[CROSSED_KEY, crossed.crossed],
		[UNDONE_KEY, crossed.undone],
	] as const) {
		if (value === "{}" && localStorage.getItem(key) === null) continue;
		if (value !== localStorage.getItem(key)) {
			localStorage.setItem(key, value);
			changed.push(key);
		}
	}
	for (const key of SHARED_KEYS()) {
		if (key === CROSSED_KEY || key === UNDONE_KEY) continue;
		const mine = localStorage.getItem(key);
		const value = keepBoth(key, mine, saved[key] ?? null);
		if (value !== null && value !== mine) {
			localStorage.setItem(key, value);
			changed.push(key);
		}
	}
	if (changed.length > 0) {
		console.info("[settings-mirror] put back", changed);
		reloadChanged(changed);
	}
	await write();
	setInterval(() => void write(), EVERY_MS);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") void write();
	});
}
