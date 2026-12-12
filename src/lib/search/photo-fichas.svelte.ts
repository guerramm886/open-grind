// The "fichas": what Gemini saw in each profile's photos, written down once
// and kept on this device, so later searches read these notes instead of
// looking at the photos again.
//
// Keyed by the profile's first photo: someone who changes it gets a new note.
//
// In the app they live in a file in the app's own data folder (the webview's
// storage can be cleared by Android when space runs low). On the web, and for
// notes written by an older version, they are in IndexedDB.

import { invoke, isTauri } from "@tauri-apps/api/core";

const DB = "photo-fichas";
const STORE = "fichas";
/** Oldest notes go once there are more than this. */
const MAX_FICHAS = 30_000;

/** Raised when what a note must say changes: older notes are written again
 *  (little by little, as searches reach them) and serve until then. */
const FICHA_VERSION = 2;

type Stored = { text: string; at: number; v?: number };

function openDb(): Promise<IDBDatabase | null> {
	return new Promise((resolve) => {
		if (typeof indexedDB === "undefined") {
			resolve(null);
			return;
		}
		try {
			const request = indexedDB.open(DB, 1);
			request.onupgradeneeded = () => {
				request.result.createObjectStore(STORE);
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => resolve(null);
			request.onblocked = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

function readDb(db: IDBDatabase): Promise<Map<string, Stored>> {
	return new Promise((resolve) => {
		const found = new Map<string, Stored>();
		try {
			const request = db
				.transaction(STORE, "readonly")
				.objectStore(STORE)
				.openCursor();
			request.onsuccess = () => {
				const cursor = request.result;
				if (!cursor) {
					resolve(found);
					return;
				}
				const value = cursor.value as Partial<Stored> | undefined;
				if (
					typeof cursor.key === "string" &&
					typeof value?.text === "string"
				)
					found.set(cursor.key, {
						text: value.text,
						at: typeof value.at === "number" ? value.at : 0,
						v: typeof value.v === "number" ? value.v : 1,
					});
				cursor.continue();
			};
			request.onerror = () => resolve(found);
		} catch {
			resolve(found);
		}
	});
}

function line(hash: string, note: Stored): string {
	return (
		JSON.stringify({ h: hash, t: note.text, a: note.at, v: note.v ?? 1 }) +
		"\n"
	);
}

/** Read the file's lines; a broken line (cut write) is skipped. */
export function parseFichaLines(content: string): Map<string, Stored> {
	const found = new Map<string, Stored>();
	for (const row of content.split("\n")) {
		if (row.trim() === "") continue;
		try {
			const value = JSON.parse(row) as {
				h?: unknown;
				t?: unknown;
				a?: unknown;
				v?: unknown;
			};
			if (typeof value.h === "string" && typeof value.t === "string")
				found.set(value.h, {
					text: value.t,
					at: typeof value.a === "number" ? value.a : 0,
					v: typeof value.v === "number" ? value.v : 1,
				});
		} catch {
			/* skip */
		}
	}
	return found;
}

class PhotoFichas {
	/** How many profiles have a note (for the screen). */
	count = $state(0);
	#byHash = new Map<string, Stored>();
	#db: IDBDatabase | null = null;
	/** The file in the app's folder is in use (else IndexedDB). */
	#native = false;
	/** Writes to the file go one after another. */
	#writing: Promise<void> = Promise.resolve();
	/** Resolves once the saved notes are in memory. */
	readonly ready: Promise<void> = this.#load();

	async #load(): Promise<void> {
		if (isTauri()) {
			try {
				this.#byHash = parseFichaLines(
					await invoke<string>("fichas_read"),
				);
				this.#native = true;
			} catch (error) {
				console.error("[fichas] file not readable", error);
			}
		}
		this.#db = await openDb();
		if (this.#db) {
			const old = await readDb(this.#db);
			// Notes an older version left in IndexedDB move to the file.
			const moved: [string, Stored][] = [];
			for (const [hash, note] of old)
				if (!this.#byHash.has(hash)) {
					this.#byHash.set(hash, note);
					moved.push([hash, note]);
				}
			if (this.#native && moved.length > 0)
				this.#append(moved.map(([hash, note]) => line(hash, note)));
		}
		this.count = this.#byHash.size;
	}

	#append(lines: string[]): void {
		const text = lines.join("");
		this.#writing = this.#writing
			.then(() => invoke("fichas_append", { lines: text }))
			.then(
				() => undefined,
				(error: unknown) => {
					// Still works from memory until the app closes.
					console.error("[fichas] could not save", error);
				},
			);
	}

	/** The note for the profile whose first photo is this one. */
	get(mediaHash: string): string | null {
		return this.#byHash.get(mediaHash)?.text ?? null;
	}

	/** Has a note written the current way (an older one is done again). */
	has(mediaHash: string): boolean {
		return this.#byHash.get(mediaHash)?.v === FICHA_VERSION;
	}

	/** Keep these notes (first photo → text). */
	save(entries: readonly (readonly [string, string])[]): void {
		if (entries.length === 0) return;
		const at = Date.now();
		for (const [hash, text] of entries)
			this.#byHash.set(hash, { text, at, v: FICHA_VERSION });
		const dropped = this.#trim();
		this.count = this.#byHash.size;
		if (this.#native) {
			if (dropped.length > 0) this.#rewrite();
			else
				this.#append(
					entries.map(([hash, text]) =>
						line(hash, { text, at, v: FICHA_VERSION }),
					),
				);
			return;
		}
		const db = this.#db;
		if (!db) return;
		try {
			const store = db.transaction(STORE, "readwrite").objectStore(STORE);
			for (const [hash, text] of entries)
				store.put({ text, at, v: FICHA_VERSION }, hash);
			for (const hash of dropped) store.delete(hash);
		} catch (error) {
			console.error("[fichas] could not save", error);
		}
	}

	#rewrite(): void {
		const content = [...this.#byHash]
			.map(([hash, note]) => line(hash, note))
			.join("");
		this.#writing = this.#writing
			.then(() => invoke("fichas_replace", { content }))
			.then(
				() => undefined,
				(error: unknown) => {
					console.error("[fichas] could not rewrite", error);
				},
			);
	}

	#trim(): string[] {
		// Trim well below the top, so the file isn't rewritten on every save.
		if (this.#byHash.size <= MAX_FICHAS) return [];
		const extra = this.#byHash.size - Math.floor(MAX_FICHAS * 0.9);
		const oldest = [...this.#byHash.entries()]
			.sort((a, b) => a[1].at - b[1].at)
			.slice(0, extra)
			.map(([hash]) => hash);
		for (const hash of oldest) this.#byHash.delete(hash);
		return oldest;
	}
}

export const photoFichas = new PhotoFichas();
