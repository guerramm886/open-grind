// Settings the phone app and the web version on the home server share, since
// both are the same account: crossed people, the greeting and the frequent
// phrases (and which ones were already sent in each chat).
//
// The server keeps the web version's settings (/api/storage). Each device
// merges its own with those and writes back what changed:
// - crossed people: a person stays crossed unless the last thing done to
//   them (on either side) was un-crossing; crosses are never lost to a merge.
// - phrase lists: if only one side changed, that side wins (so deleting a
//   phrase travels too); if both changed, they are joined, never dropped.
// - the rest of the greeting: the side changed last wins.
// - phrases already sent per chat: joined.
// Nothing here touches photos or videos.

import { invoke } from "@tauri-apps/api/core";

import {
	ALBUM_KEY,
	greeting,
	PHOTOS_KEY,
	PHRASES_KEY,
	REUSABLE_KEY,
	STORAGE_KEY as GREETING_KEY,
	WRAP_KEY,
} from "$lib/chat/greeting.svelte";
import { USED_PHRASES_KEY, usedPhrases } from "$lib/chat/used-phrases.svelte";
import {
	CROSSED_KEY,
	swipeDecisions,
	UNDONE_KEY,
} from "$lib/grid/swipe-decisions.svelte";
import { mediaSets, SETS_KEY } from "$lib/chat/media-sets.svelte";
import { filterPresets, PRESETS_KEY } from "$lib/grid/filter-presets.svelte";
import { isWebServer } from "$lib/platform/os";
import { NOTES_KEY, profileNotes } from "$lib/profile/profile-notes.svelte";

/** Every key shared between the phone and the home server. */
export const SHARED_KEYS = (): string[] => [
	...Object.keys(SHARED),
	CROSSED_KEY,
	UNDONE_KEY,
];

type Kind = "latest" | "list" | "byChat" | "byKey" | "byId";

const SHARED: Record<string, Kind> = {
	[GREETING_KEY]: "latest",
	[PHRASES_KEY]: "list",
	[REUSABLE_KEY]: "list",
	[ALBUM_KEY]: "latest",
	[PHOTOS_KEY]: "latest",
	[WRAP_KEY]: "latest",
	[USED_PHRASES_KEY]: "byChat",
	// Same account only (see home-server): notes, photo sets, filter presets.
	[NOTES_KEY]: "byKey",
	[SETS_KEY]: "byId",
	[PRESETS_KEY]: "byId",
};

/** Notes by profile: everyone's notes kept; for the same profile this
 *  device's wins if it changed it (or the other side has none). */
function joinByKey(
	local: string | null,
	remote: string | null,
	was: string | null,
): string | null {
	if (local === null) return remote;
	if (remote === null) return local;
	const mine = parseObject(local);
	const before = parseObject(was);
	const out: Record<string, unknown> = { ...parseObject(remote) };
	for (const [key, value] of Object.entries(mine)) {
		const empty = typeof value === "string" && value.trim() === "";
		if (out[key] === undefined || (value !== before[key] && !empty))
			out[key] = value;
		else if (value !== before[key] && empty && before[key] !== undefined)
			out[key] = value; // erased here on purpose
	}
	return JSON.stringify(out);
}

function parseArray(text: string | null): { id?: unknown }[] | null {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		return Array.isArray(value) ? (value as { id?: unknown }[]) : null;
	} catch {
		return null;
	}
}

/** Lists of things with an id (sets, presets): both sides' kept, this
 *  device's version of the same id first. */
function joinById(local: string | null, remote: string | null): string | null {
	const mine = parseArray(local);
	const theirs = parseArray(remote);
	if (mine === null) return remote;
	if (theirs === null) return local;
	const seen = new Set(mine.map((item) => item?.id));
	return JSON.stringify([
		...mine,
		...theirs.filter((item) => !seen.has(item?.id)),
	]);
}

/**
 * Put together a setting from two copies without losing either side
 * (restoring a backup, or the native copy after the webview lost something).
 * `mine` is what the app has now.
 */
export function keepBoth(
	key: string,
	mine: string | null,
	theirs: string | null,
): string | null {
	if (mine === null) return theirs;
	if (theirs === null || mine === theirs) return mine;
	switch (SHARED[key]) {
		case "list":
			return joinLists(mine, theirs);
		case "byChat":
			return joinByChat(mine, theirs);
		case "byKey":
			return joinByKey(mine, theirs, null);
		case "byId":
			return joinById(mine, theirs);
		default:
			return mine;
	}
}

/** Re-read every store whose keys changed. */
export function reloadChanged(changed: string[]): void {
	if (changed.includes(CROSSED_KEY)) swipeDecisions.reload();
	if (changed.includes(USED_PHRASES_KEY)) usedPhrases.reload();
	if (changed.includes(NOTES_KEY)) profileNotes.reload();
	if (changed.includes(SETS_KEY)) mediaSets.reload();
	if (changed.includes(PRESETS_KEY)) filterPresets.reload();
	if (
		changed.some(
			(key) =>
				SHARED[key] === "latest" ||
				key === PHRASES_KEY ||
				key === REUSABLE_KEY,
		)
	)
		greeting.reload();
}

export type Device = "phone" | "web";
const other = (device: Device): Device =>
	device === "phone" ? "web" : "phone";
/** key → value this device had after its last merge. */
const baseKey = (device: Device) => `shared-sync-base-${device}-v1`;
/** key → when this device last saw the key change here (ms). */
const stampsKey = (device: Device) => `shared-sync-stamps-${device}-v1`;

type Values = Record<string, string | null>;

function parseObject(text: string | null | undefined): Record<string, unknown> {
	if (!text) return {};
	try {
		const value: unknown = JSON.parse(text);
		return value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function parseStrings(text: string | null): string[] | null {
	if (text === null) return null;
	try {
		const value: unknown = JSON.parse(text);
		return Array.isArray(value)
			? value.filter((item): item is string => typeof item === "string")
			: null;
	} catch {
		return null;
	}
}

function joinLists(local: string, remote: string): string {
	const mine = parseStrings(local);
	const theirs = parseStrings(remote);
	if (mine === null) return remote;
	if (theirs === null) return local;
	// Each phrase once, even if one side already had it twice.
	return JSON.stringify([...new Set([...mine, ...theirs])]);
}

function joinByChat(
	local: string | null,
	remote: string | null,
): string | null {
	if (local === null) return remote;
	if (remote === null) return local;
	const mine = parseObject(local);
	const theirs = parseObject(remote);
	const out: Record<string, string[]> = {};
	for (const [chat, list] of Object.entries(theirs))
		if (Array.isArray(list))
			out[chat] = list.filter((p) => typeof p === "string");
	for (const [chat, list] of Object.entries(mine)) {
		if (!Array.isArray(list)) continue;
		const phrases = list.filter((p): p is string => typeof p === "string");
		const known = out[chat] ?? [];
		// Re-inserted last: this device's chats keep their recent order.
		delete out[chat];
		out[chat] = [...phrases, ...known.filter((p) => !phrases.includes(p))];
	}
	// Same limit as used-phrases.svelte.ts (the most recent chats).
	return JSON.stringify(Object.fromEntries(Object.entries(out).slice(-400)));
}

const time = (value: unknown): number =>
	typeof value === "number" ? value : 0;

/** Crossed people of both sides, minus the ones un-crossed after their cross. */
export function mergeCrossed(
	local: { crossed: string | null; undone: string | null },
	remote: { crossed: string | null; undone: string | null },
): { crossed: string; undone: string } {
	const undone: Record<string, number> = {};
	for (const source of [
		parseObject(local.undone),
		parseObject(remote.undone),
	])
		for (const [id, at] of Object.entries(source))
			if (typeof at === "number")
				undone[id] = Math.max(undone[id] ?? 0, at);
	const crossed: Record<string, true | number> = {};
	for (const source of [
		parseObject(local.crossed),
		parseObject(remote.crossed),
	])
		for (const [id, value] of Object.entries(source)) {
			if (value !== true && typeof value !== "number") continue;
			const before = crossed[id];
			crossed[id] =
				before === undefined
					? value
					: Math.max(time(before), time(value)) || true;
		}
	for (const [id, value] of Object.entries(crossed))
		if ((undone[id] ?? 0) > time(value)) delete crossed[id];
	return { crossed: JSON.stringify(crossed), undone: JSON.stringify(undone) };
}

export type MergeResult = {
	/** What this device should keep (only keys that change). */
	local: Record<string, string>;
	/** What to write on the server (only keys that change). */
	remote: Record<string, string>;
	/** This device's new base and stamps (always written). */
	base: string;
	stamps: string;
};

/**
 * Merge this device's shared settings with the server's copy. `local` holds
 * the shared keys, this device's base and stamps; `remote` is the whole
 * /api/storage object.
 */
export function mergeShared(
	device: Device,
	local: Values,
	remote: Record<string, unknown>,
	now = Date.now(),
): MergeResult {
	const text = (value: unknown) => (typeof value === "string" ? value : null);
	const base = parseObject(local[baseKey(device)]);
	const stamps = parseObject(local[stampsKey(device)]);
	const theirStamps = parseObject(text(remote[stampsKey(other(device))]));
	const outLocal: Record<string, string> = {};
	const outRemote: Record<string, string> = {};
	const nextBase: Record<string, string> = {};

	const settle = (
		key: string,
		value: string | null,
		mine: string | null,
		theirs: string | null,
	) => {
		if (value === null) return;
		if (value !== mine) outLocal[key] = value;
		if (value !== theirs) outRemote[key] = value;
		nextBase[key] = value;
	};

	for (const [key, kind] of Object.entries(SHARED)) {
		const mine = local[key] ?? null;
		const theirs = text(remote[key]);
		const was = text(base[key]);
		const changedHere = mine !== was;
		const changedThere = theirs !== was;
		if (changedHere && mine !== null) stamps[key] = now;
		let value: string | null;
		if (mine === theirs) value = mine;
		else if (kind === "byChat") value = joinByChat(mine, theirs);
		else if (kind === "byKey") value = joinByKey(mine, theirs, was);
		else if (kind === "byId" && changedHere && changedThere)
			value = joinById(mine, theirs);
		else if (mine === null) value = theirs;
		else if (theirs === null) value = mine;
		else if (!changedHere) value = theirs;
		else if (!changedThere) value = mine;
		else if (kind === "list") value = joinLists(mine, theirs);
		// First merge ever, nobody knows who changed it last: the phone's.
		else if (was === null && theirStamps[key] === undefined)
			value = device === "phone" ? mine : theirs;
		else
			value = time(stamps[key]) >= time(theirStamps[key]) ? mine : theirs;
		settle(key, value, mine, theirs);
	}

	const mineCrossed = local[CROSSED_KEY] ?? null;
	const mineUndone = local[UNDONE_KEY] ?? null;
	const theirCrossed = text(remote[CROSSED_KEY]);
	const theirUndone = text(remote[UNDONE_KEY]);
	if (mineCrossed !== null || theirCrossed !== null) {
		const merged = mergeCrossed(
			{ crossed: mineCrossed, undone: mineUndone },
			{ crossed: theirCrossed, undone: theirUndone },
		);
		settle(CROSSED_KEY, merged.crossed, mineCrossed, theirCrossed);
		settle(UNDONE_KEY, merged.undone, mineUndone, theirUndone);
	}

	const stampsText = JSON.stringify(stamps);
	// The other side reads this device's stamps to settle "both changed".
	if (text(remote[stampsKey(device)]) !== stampsText)
		outRemote[stampsKey(device)] = stampsText;
	return {
		local: outLocal,
		remote: outRemote,
		base: JSON.stringify(nextBase),
		stamps: stampsText,
	};
}

function readLocal(device: Device): Values {
	const values: Values = {};
	for (const key of [
		...Object.keys(SHARED),
		CROSSED_KEY,
		UNDONE_KEY,
		baseKey(device),
		stampsKey(device),
	])
		values[key] = localStorage.getItem(key);
	return values;
}

export type StorageIo = {
	get(): Promise<string>;
	set(body: string): Promise<void>;
};

let running = false;

/** One merge with the server. Returns how many settings changed here. */
export async function syncShared(
	device: Device,
	io: StorageIo,
): Promise<number> {
	if (running) return 0;
	running = true;
	try {
		const remote = parseObject(await io.get());
		const result = mergeShared(device, readLocal(device), remote);
		// The server first: if that fails, the next merge starts from the
		// same base and nothing is lost.
		if (Object.keys(result.remote).length > 0)
			await io.set(JSON.stringify({ set: result.remote }));
		for (const [key, value] of Object.entries(result.local))
			localStorage.setItem(key, value);
		localStorage.setItem(baseKey(device), result.base);
		localStorage.setItem(stampsKey(device), result.stamps);
		const changed = Object.keys(result.local);
		reloadChanged(changed);
		return changed.length;
	} finally {
		running = false;
	}
}

/** The phone talks to the server from Rust (plain http on the home network). */
export function phoneIo(url: string, password: string): StorageIo {
	return {
		get: () => invoke<string>("home_server_storage_get", { url, password }),
		set: (body) =>
			invoke("home_server_storage_set", { url, password, body }),
	};
}

const webIo: StorageIo = {
	async get() {
		const response = await fetch("/api/storage", { cache: "no-store" });
		if (!response.ok) throw new Error(`status ${response.status}`);
		return response.text();
	},
	async set(body) {
		const response = await fetch("/api/storage", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		if (!response.ok) throw new Error(`status ${response.status}`);
	},
};

const WEB_EVERY_MS = 60 * 1000;

/** In the web version: pick up what the phone sent, while the page is open. */
export function startWebSharedSync(): void {
	if (typeof window === "undefined" || !isWebServer()) return;
	const run = () => {
		if (document.visibilityState !== "visible") return;
		syncShared("web", webIo).catch((error: unknown) =>
			console.warn("[shared-settings] web merge failed", error),
		);
	};
	setTimeout(run, 5000);
	setInterval(run, WEB_EVERY_MS);
	document.addEventListener("visibilitychange", run);
}
