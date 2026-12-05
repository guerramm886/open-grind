// A one-tap greeting message plus a set of frequent phrases, configured once
// and kept on this device.

import type { DrawerMedia } from "$lib/api/messaging/drawer";

export const STORAGE_KEY = "greeting-message-v1";
export const PHRASES_KEY = "greeting-phrases-v1";
export const ALBUM_KEY = "greeting-album-v1";
export const WRAP_KEY = "greeting-phrases-wrap-v1";
export const PHOTOS_KEY = "greeting-photos-v1";
export const REUSABLE_KEY = "greeting-phrases-reusable-v1";

class Greeting {
	message = $state(load());
	phrases = $state<string[]>(loadPhrases());
	/** An album of yours to auto-share with the greeting, or null for none. */
	albumId = $state<number | null>(loadAlbumId());
	/** Show the quick phrases wrapped over a few rows instead of one scrolling row. */
	phrasesWrap = $state<boolean>(loadWrap());
	/** Photos (from your reusable media drawer) sent along with the greeting. */
	photos = $state<DrawerMedia[]>(loadPhotos());
	/** Phrases that are never struck through after use: sent again at will. */
	reusablePhrases = $state<string[]>(loadReusable());

	/** Read again after the other device's phrases were merged in. */
	reload(): void {
		this.message = load();
		this.phrases = loadPhrases();
		this.albumId = loadAlbumId();
		this.phrasesWrap = loadWrap();
		this.photos = loadPhotos();
		this.reusablePhrases = loadReusable();
	}

	isReusable(phrase: string): boolean {
		return this.reusablePhrases.includes(phrase.trim());
	}

	saveReusable(phrases: string[]): void {
		this.reusablePhrases = [
			...new Set(
				phrases
					.map((phrase) => phrase.trim())
					.filter((phrase) => phrase !== ""),
			),
		];
		try {
			localStorage.setItem(
				REUSABLE_KEY,
				JSON.stringify(this.reusablePhrases),
			);
		} catch (error) {
			console.error(error);
		}
	}

	get configured(): boolean {
		return this.message.trim() !== "";
	}

	save(message: string): void {
		this.message = message;
		try {
			localStorage.setItem(STORAGE_KEY, message);
		} catch (error) {
			console.error(error);
		}
	}

	savePhrases(phrases: string[]): void {
		// Each phrase once: a repeat broke the phrase bar (each_key_duplicate).
		this.phrases = [
			...new Set(
				phrases
					.map((phrase) => phrase.trim())
					.filter((phrase) => phrase !== ""),
			),
		];
		try {
			localStorage.setItem(PHRASES_KEY, JSON.stringify(this.phrases));
		} catch (error) {
			console.error(error);
		}
	}

	saveAlbum(albumId: number | null): void {
		this.albumId = albumId;
		try {
			localStorage.setItem(ALBUM_KEY, JSON.stringify(albumId));
		} catch (error) {
			console.error(error);
		}
	}

	saveWrap(wrap: boolean): void {
		this.phrasesWrap = wrap;
		try {
			localStorage.setItem(WRAP_KEY, JSON.stringify(wrap));
		} catch (error) {
			console.error(error);
		}
	}

	savePhotos(photos: DrawerMedia[]): void {
		this.photos = photos;
		try {
			localStorage.setItem(PHOTOS_KEY, JSON.stringify(photos));
		} catch (error) {
			console.error(error);
		}
	}
}

function loadPhotos(): DrawerMedia[] {
	try {
		const raw = localStorage.getItem(PHOTOS_KEY);
		if (!raw) return [];
		const list: unknown = JSON.parse(raw);
		return Array.isArray(list) ? (list as DrawerMedia[]) : [];
	} catch {
		return [];
	}
}

function loadWrap(): boolean {
	try {
		return localStorage.getItem(WRAP_KEY) === "true";
	} catch {
		return false;
	}
}

function loadAlbumId(): number | null {
	try {
		const raw = localStorage.getItem(ALBUM_KEY);
		if (!raw) return null;
		const value: unknown = JSON.parse(raw);
		return typeof value === "number" ? value : null;
	} catch {
		return null;
	}
}

function load(): string {
	try {
		return localStorage.getItem(STORAGE_KEY) ?? "";
	} catch {
		return "";
	}
}

function loadReusable(): string[] {
	try {
		const list: unknown = JSON.parse(
			localStorage.getItem(REUSABLE_KEY) ?? "[]",
		);
		return Array.isArray(list)
			? list.filter((item): item is string => typeof item === "string")
			: [];
	} catch {
		return [];
	}
}

function loadPhrases(): string[] {
	try {
		const raw = localStorage.getItem(PHRASES_KEY);
		if (!raw) return [];
		const list: unknown = JSON.parse(raw);
		// Lists saved before repeats were removed still show every phrase once.
		return Array.isArray(list)
			? [
					...new Set(
						list.filter(
							(item): item is string => typeof item === "string",
						),
					),
				]
			: [];
	} catch {
		return [];
	}
}

export const greeting = new Greeting();
