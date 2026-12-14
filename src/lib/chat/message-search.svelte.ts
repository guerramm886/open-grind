// Search inside the chats ("¿a quién le dije tal cosa?"). Grindr keeps the
// messages on its servers and has no search, so the app reads the chats
// slowly in the background and keeps only their text, here on the phone
// (IndexedDB, a few MB at most). After the first full pass only chats with
// new activity are read again, and only their newest messages.

// In the app the text lives in a file in the app's own folder (the webview's
// storage can be cleared by Android when space runs low); what an older
// version left in IndexedDB moves there. On the web it stays in IndexedDB.

import { invoke, isTauri } from "@tauri-apps/api/core";

import { getConversations } from "$lib/api/messaging/conversations";
import {
	ConversationUnavailableError,
	getConversationMessages,
} from "$lib/api/messaging/messages";

/** [when, 1 if I sent it, text] */
type Line = [number, 0 | 1, string];

export type ChatDoc = {
	id: string;
	name: string;
	/** Newest message already read (ms). */
	newest: number;
	lines: Line[];
};

function isLine(value: unknown): value is Line {
	return (
		Array.isArray(value) &&
		typeof value[0] === "number" &&
		(value[1] === 0 || value[1] === 1) &&
		typeof value[2] === "string"
	);
}

/** A chat as read from a file or a copy; null when it is not one. */
export function asChatDoc(value: unknown): ChatDoc | null {
	if (typeof value !== "object" || value === null) return null;
	const { id, name, newest, lines } = value as Partial<ChatDoc>;
	if (typeof id !== "string" || !Array.isArray(lines)) return null;
	return {
		id,
		name: typeof name === "string" ? name : "Sin nombre",
		newest: typeof newest === "number" ? newest : 0,
		lines: lines.filter(isLine),
	};
}

/** The file's lines; a chat written twice keeps its last line, and a
 *  broken line (cut write) is skipped. */
export function parseChatLines(content: string): Map<string, ChatDoc> {
	const found = new Map<string, ChatDoc>();
	for (const row of content.split("\n")) {
		if (row.trim() === "") continue;
		try {
			const doc = asChatDoc(JSON.parse(row));
			if (doc) found.set(doc.id, doc);
		} catch {
			/* skip */
		}
	}
	return found;
}

const lineKey = (line: Line) => `${line[0]}|${line[1]}|${line[2]}`;

/** Both copies of a chat as one: every message of either, none twice. */
export function mergeChatDocs(mine: ChatDoc | undefined, theirs: ChatDoc): ChatDoc {
	if (!mine) return theirs;
	const lines = new Map<string, Line>();
	for (const line of mine.lines) lines.set(lineKey(line), line);
	for (const line of theirs.lines) lines.set(lineKey(line), line);
	return {
		id: mine.id,
		name: mine.name && mine.name !== "Sin nombre" ? mine.name : theirs.name,
		// Only what this device itself read up to: the rest is read again.
		newest: mine.newest,
		lines: [...lines.values()].sort((a, b) => a[0] - b[0]),
	};
}

export type MessageHit = {
	conversationId: string;
	name: string;
	at: number;
	mine: boolean;
	snippet: string;
};

const DB_NAME = "og-chat-search";
const STORE = "chats";
const PAUSE_MS = 150;
/** Chats read at the same time. */
const WORKERS = 3;
const MAX_INBOX_PAGES = 300;
const MAX_MESSAGE_PAGES = 200;
const MAX_HITS = 60;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function normalizeText(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase();
}

function textOf(message: { type: string; body?: unknown }): string | null {
	const body = (
		typeof message.body === "object" && message.body !== null
			? message.body
			: {}
	) as Record<string, unknown>;
	const field = (key: string) =>
		typeof body[key] === "string" && body[key] !== ""
			? (body[key] as string)
			: null;
	switch (message.type) {
		case "Text":
			return field("text");
		case "AlbumContentReply":
			return field("albumContentReply");
		case "ProfilePhotoReply":
			return field("photoContentReply");
		default:
			return null;
	}
}

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 1);
		request.onupgradeneeded = () =>
			request.result.createObjectStore(STORE, { keyPath: "id" });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error("indexedDB"));
	});
}

class MessageSearch {
	/** Chats read at least once / chats in the inbox (while updating). */
	indexed = $state(0);
	total = $state(0);
	running = $state(false);
	/** Bumped when the index changes, so open results refresh. */
	version = $state(0);

	#docs = new Map<string, ChatDoc>();
	#loaded: Promise<void> | null = null;
	#db: Promise<IDBDatabase> | null = null;
	#lastRun = 0;

	#database(): Promise<IDBDatabase> {
		this.#db ??= openDb();
		return this.#db;
	}

	/** The file in the app's folder is in use (else IndexedDB). */
	#native = false;
	/** Writes to the file go one after another. */
	#writing: Promise<void> = Promise.resolve();
	/** Lines added to the file since it was last written whole. */
	#appended = 0;

	load(): Promise<void> {
		this.#loaded ??= (async () => {
			if (isTauri()) {
				try {
					const content = await invoke<string>("chat_texts_read");
					this.#docs = parseChatLines(content);
					this.#appended =
						content.split("\n").filter(Boolean).length - this.#docs.size;
					this.#native = true;
				} catch (error) {
					console.error("[message-search] file not readable", error);
				}
			}
			try {
				const db = await this.#database();
				const docs = await new Promise<ChatDoc[]>((resolve, reject) => {
					const request = db
						.transaction(STORE, "readonly")
						.objectStore(STORE)
						.getAll();
					request.onsuccess = () => resolve(request.result as ChatDoc[]);
					request.onerror = () => reject(request.error ?? new Error("read"));
				});
				// What an older version left in IndexedDB moves to the file.
				const moved: ChatDoc[] = [];
				for (const raw of docs) {
					const doc = asChatDoc(raw);
					if (!doc) continue;
					const known = this.#docs.get(doc.id);
					if (known && known.lines.length >= doc.lines.length) continue;
					const kept = known
						? { ...mergeChatDocs(known, doc), newest: Math.max(known.newest, doc.newest) }
						: doc;
					this.#docs.set(doc.id, kept);
					moved.push(kept);
				}
				if (this.#native && moved.length > 0) this.#append(moved);
			} catch (error) {
				console.error("[message-search] could not load", error);
			}
			this.indexed = this.#docs.size;
			this.version += 1;
		})();
		return this.#loaded;
	}

	#append(docs: ChatDoc[]): void {
		this.#appended += docs.length;
		// Now and then the file is written whole, without the old lines of
		// chats that were written again.
		if (this.#appended > Math.max(300, this.#docs.size)) {
			this.#appended = 0;
			const content = [...this.#docs.values()]
				.map((doc) => JSON.stringify(doc) + "\n")
				.join("");
			this.#writing = this.#writing
				.then(() => invoke("chat_texts_replace", { content }))
				.then(
					() => undefined,
					(error: unknown) =>
						console.error("[message-search] could not rewrite", error),
				);
			return;
		}
		const lines = docs.map((doc) => JSON.stringify(doc) + "\n").join("");
		this.#writing = this.#writing
			.then(() => invoke("chat_texts_append", { lines }))
			.then(
				() => undefined,
				(error: unknown) =>
					// Still works from memory until the app closes.
					console.error("[message-search] not saved", error),
			);
	}

	/** Every chat kept here, for the copy protected with its own key. */
	async allDocs(): Promise<ChatDoc[]> {
		await this.load();
		return [...this.#docs.values()];
	}

	/** Add chats from a copy: messages missing here are added, nothing is
	 *  removed. Returns how many messages were new. */
	async mergeDocs(docs: readonly ChatDoc[]): Promise<number> {
		await this.load();
		let added = 0;
		for (const doc of docs) {
			const known = this.#docs.get(doc.id);
			const merged = mergeChatDocs(known, doc);
			const gained = merged.lines.length - (known?.lines.length ?? 0);
			if (gained <= 0) continue;
			added += gained;
			await this.#save(merged);
		}
		this.#changed(true);
		return added;
	}

	/** Other chats with this same person (from another account of yours),
	 *  oldest first. */
	chatsWith(profileId: number, exceptConversationId: string): ChatDoc[] {
		void this.version;
		const side = String(profileId);
		return [...this.#docs.values()]
			.filter(
				(doc) =>
					doc.id !== exceptConversationId &&
					doc.lines.length > 0 &&
					doc.id.split(":").includes(side),
			)
			.sort((a, b) => (a.lines[0]?.[0] ?? 0) - (b.lines[0]?.[0] ?? 0));
	}

	/** Show new results at most every second and a half while reading. */
	#lastBump = 0;
	#changed(now = false): void {
		this.indexed = this.#docs.size;
		if (now || Date.now() - this.#lastBump > 1500) {
			this.#lastBump = Date.now();
			this.version += 1;
		}
	}

	/** Lower-case, accent-free copy of each chat's lines, made once. */
	#plain = new Map<string, string[]>();

	#plainOf(doc: ChatDoc): string[] {
		let plain = this.#plain.get(doc.id);
		if (!plain || plain.length !== doc.lines.length) {
			plain = doc.lines.map((line) => normalizeText(line[2]));
			this.#plain.set(doc.id, plain);
		}
		return plain;
	}

	async #save(doc: ChatDoc): Promise<void> {
		this.#docs.set(doc.id, doc);
		this.#plain.delete(doc.id);
		if (this.#native) {
			this.#append([doc]);
			return;
		}
		try {
			const db = await this.#database();
			await new Promise<void>((resolve, reject) => {
				const tx = db.transaction(STORE, "readwrite");
				tx.objectStore(STORE).put(doc);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error ?? new Error("write"));
			});
		} catch (error) {
			console.error("[message-search] not saved", error);
		}
	}

	/**
	 * Read what changed since the last time (all chats the first time),
	 * slowly, in the background. At most once every 10 minutes.
	 */
	async update(ourProfileId: number): Promise<void> {
		if (this.running || Date.now() - this.#lastRun < 10 * 60_000) return;
		this.running = true;
		this.#lastRun = Date.now();
		try {
			await this.load();
			// Chats are read as each inbox page arrives (newest chats first,
			// the ones most likely searched), several at a time.
			let page: number | null = 1;
			let failures = 0;
			let seen = 0;
			let stop = false;
			for (
				let turn = 0;
				page !== null && turn < MAX_INBOX_PAGES && !stop;
				turn += 1
			) {
				const result = await getConversations({ page });
				const chats = result.entries.map((entry) => ({
					id: entry.data.conversationId,
					name: entry.data.name,
					last: entry.data.lastActivityTimestamp,
				}));
				seen += chats.length;
				this.total = seen;
				const todo: typeof chats = [];
				for (const chat of chats) {
					const known = this.#docs.get(chat.id);
					if (known && known.newest >= chat.last) {
						if (known.name !== chat.name && chat.name)
							await this.#save({ ...known, name: chat.name });
					} else todo.push(chat);
				}
				const worker = async () => {
					for (let chat = todo.shift(); chat && !stop; chat = todo.shift()) {
						while (document.visibilityState !== "visible") await sleep(2000);
						try {
							await this.#readChat(chat, this.#docs.get(chat.id), ourProfileId);
							failures = 0;
						} catch (error) {
							if (error instanceof ConversationUnavailableError) continue;
							console.error("[message-search] chat failed", chat.id, error);
							// Grindr refusing: stop for now, try again later.
							if (++failures >= 4) stop = true;
							else await sleep(3000);
						}
						this.#changed();
					}
				};
				await Promise.all(Array.from({ length: WORKERS }, worker));
				page =
					result.nextPage !== null && result.nextPage !== page
						? result.nextPage
						: null;
			}
			this.#changed(true);
		} catch (error) {
			console.error("[message-search] update failed", error);
		} finally {
			this.running = false;
		}
	}

	async #readChat(
		chat: { id: string; name: string },
		known: ChatDoc | undefined,
		ourProfileId: number,
	): Promise<void> {
		const since = known?.newest ?? 0;
		const lines = new Map<string, Line>();
		let newest = since;
		let pageKey: string | undefined;
		let name = chat.name;
		for (let turn = 0; turn < MAX_MESSAGE_PAGES; turn += 1) {
			const page = await getConversationMessages({
				conversationId: chat.id,
				pageKey,
			});
			name ||= page.profile.name ?? "";
			let reachedKnown = false;
			for (const message of page.messages) {
				if (message.timestamp <= since) {
					reachedKnown = true;
					continue;
				}
				newest = Math.max(newest, message.timestamp);
				if (message.unsent) continue;
				const text = textOf(message);
				if (text)
					lines.set(message.messageId, [
						message.timestamp,
						message.senderId === ourProfileId ? 1 : 0,
						text,
					]);
			}
			await sleep(PAUSE_MS);
			const next = page.messages.at(-1)?.messageId;
			if (reachedKnown || next === undefined || next === pageKey) break;
			pageKey = next;
		}
		// By content too: a message that came in a copy is not added again.
		const byContent = new Map<string, Line>();
		for (const line of known?.lines ?? []) byContent.set(lineKey(line), line);
		for (const line of lines.values()) byContent.set(lineKey(line), line);
		const all = [...byContent.values()].sort((a, b) => a[0] - b[0]);
		await this.#save({
			id: chat.id,
			name: name || known?.name || "Sin nombre",
			newest: Math.max(newest, since, 1),
			lines: all,
		});
	}

	/** Messages containing every word of `query`, newest first. */
	search(query: string): MessageHit[] {
		void this.version;
		const words = normalizeText(query).split(/\s+/).filter(Boolean);
		if (words.length === 0) return [];
		const hits: MessageHit[] = [];
		for (const doc of this.#docs.values()) {
			const plainLines = this.#plainOf(doc);
			for (const [index, [at, mine, text]] of doc.lines.entries()) {
				const plain = plainLines[index] ?? "";
				if (!words.every((word) => plain.includes(word))) continue;
				const where = plain.indexOf(words[0] ?? "");
				const from = Math.max(0, where - 30);
				hits.push({
					conversationId: doc.id,
					name: doc.name,
					at,
					mine: mine === 1,
					snippet:
						(from > 0 ? "…" : "") +
						text.slice(from, from + 120) +
						(text.length > from + 120 ? "…" : ""),
				});
			}
		}
		return hits.sort((a, b) => b.at - a.at).slice(0, MAX_HITS);
	}
}

export const messageSearch = new MessageSearch();
