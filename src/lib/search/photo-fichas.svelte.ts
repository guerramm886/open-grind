// The "fichas": what Gemini saw in each profile's photos, written down once
// and kept on this device, so later searches read these notes instead of
// looking at the photos again.
//
// Keyed by the profile's first photo: someone who changes it gets a new note.
// This is a cache that can always be made again (it is NOT saved media), so it
// lives in IndexedDB, out of localStorage's small space.

const DB = "photo-fichas";
const STORE = "fichas";
/** Oldest notes go once there are more than this. */
const MAX_FICHAS = 30_000;

type Stored = { text: string; at: number };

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

class PhotoFichas {
	/** How many profiles have a note (for the screen). */
	count = $state(0);
	#byHash = new Map<string, Stored>();
	#db: IDBDatabase | null = null;
	/** Resolves once the saved notes are in memory. */
	readonly ready: Promise<void> = this.#load();

	async #load(): Promise<void> {
		this.#db = await openDb();
		const db = this.#db;
		if (!db) return;
		await new Promise<void>((resolve) => {
			try {
				const request = db
					.transaction(STORE, "readonly")
					.objectStore(STORE)
					.openCursor();
				request.onsuccess = () => {
					const cursor = request.result;
					if (!cursor) {
						resolve();
						return;
					}
					const value = cursor.value as Partial<Stored> | undefined;
					if (
						typeof cursor.key === "string" &&
						typeof value?.text === "string"
					)
						this.#byHash.set(cursor.key, {
							text: value.text,
							at: typeof value.at === "number" ? value.at : 0,
						});
					cursor.continue();
				};
				request.onerror = () => resolve();
			} catch {
				resolve();
			}
		});
		this.count = this.#byHash.size;
	}

	/** The note for the profile whose first photo is this one. */
	get(mediaHash: string): string | null {
		return this.#byHash.get(mediaHash)?.text ?? null;
	}

	has(mediaHash: string): boolean {
		return this.#byHash.has(mediaHash);
	}

	/** Keep these notes (first photo → text). */
	save(entries: readonly (readonly [string, string])[]): void {
		if (entries.length === 0) return;
		const at = Date.now();
		for (const [hash, text] of entries) this.#byHash.set(hash, { text, at });
		const dropped = this.#trim();
		this.count = this.#byHash.size;
		const db = this.#db;
		if (!db) return;
		try {
			const store = db.transaction(STORE, "readwrite").objectStore(STORE);
			for (const [hash, text] of entries) store.put({ text, at }, hash);
			for (const hash of dropped) store.delete(hash);
		} catch (error) {
			// Still works from memory until the app closes.
			console.error("[fichas] could not save", error);
		}
	}

	#trim(): string[] {
		const extra = this.#byHash.size - MAX_FICHAS;
		if (extra <= 0) return [];
		const oldest = [...this.#byHash.entries()]
			.sort((a, b) => a[1].at - b[1].at)
			.slice(0, extra)
			.map(([hash]) => hash);
		for (const hash of oldest) this.#byHash.delete(hash);
		return oldest;
	}
}

export const photoFichas = new PhotoFichas();
