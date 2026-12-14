// A copy of the chats' text on the user's own server (the Home Assistant
// add-on), locked with a key of its own. The server only ever holds the locked
// copy: whoever syncs with that server, or signs in to it, cannot read the
// chats without this key. Nothing of this travels with the normal sync, and
// the chats come back only with the "Traer chats" button.

import { homeServer } from "$lib/backup/home-server.svelte";
import { phoneIo, type StorageIo } from "$lib/backup/shared-settings.svelte";
import { isWebServer } from "$lib/platform/os";
import { fromBase64, toBase64 } from "$lib/util/base64";
import {
	asChatDoc,
	type ChatDoc,
	mergeChatDocs,
	messageSearch,
} from "./message-search.svelte";

/** Where the locked copy sits in the server's storage. */
export const VAULT_KEY = "chat-vault-v1";
/** The key, kept on this phone only (never sent, never in a backup). */
export const VAULT_PASS_KEY = "chat-vault-pass-v1";
const SENT_KEY = "chat-vault-sent-v1";
const ITERATIONS = 250_000;

type Locked = { v: 1; salt: string; iv: string; data: string; at: number };

export class WrongKeyError extends Error {}

function subtle(): SubtleCrypto {
	if (typeof crypto === "undefined" || !crypto.subtle)
		throw new Error(
			"este navegador no puede cifrar en una página http: hacelo desde la app del celular",
		);
	return crypto.subtle;
}

async function keyFrom(pass: string, salt: Uint8Array): Promise<CryptoKey> {
	const material = await subtle().importKey(
		"raw",
		new TextEncoder().encode(pass),
		"PBKDF2",
		false,
		["deriveKey"],
	);
	return subtle().deriveKey(
		{ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: ITERATIONS },
		material,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

async function pipe(bytes: Uint8Array, through: GenericTransformStream): Promise<Uint8Array> {
	const writer = through.writable.getWriter();
	const written = writer.write(bytes).then(() => writer.close());
	const reader = (through.readable as ReadableStream<Uint8Array>).getReader();
	const parts: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		parts.push(value);
		size += value.length;
	}
	await written;
	const out = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** Lock the chats with the key. */
export async function lockChats(docs: readonly ChatDoc[], pass: string): Promise<string> {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const plain = await pipe(
		new TextEncoder().encode(JSON.stringify(docs)),
		new CompressionStream("gzip"),
	);
	const data = await subtle().encrypt(
		{ name: "AES-GCM", iv: iv as BufferSource },
		await keyFrom(pass, salt),
		plain as BufferSource,
	);
	const locked: Locked = {
		v: 1,
		salt: toBase64(salt),
		iv: toBase64(iv),
		data: toBase64(new Uint8Array(data)),
		at: Date.now(),
	};
	return JSON.stringify(locked);
}

/** Open a locked copy. Throws WrongKeyError when the key is not its key. */
export async function unlockChats(text: string, pass: string): Promise<ChatDoc[]> {
	const locked = JSON.parse(text) as Partial<Locked>;
	if (
		locked.v !== 1 ||
		typeof locked.salt !== "string" ||
		typeof locked.iv !== "string" ||
		typeof locked.data !== "string"
	)
		throw new Error("la copia del servidor no se entiende");
	let plain: ArrayBuffer;
	try {
		plain = await subtle().decrypt(
			{ name: "AES-GCM", iv: fromBase64(locked.iv) as BufferSource },
			await keyFrom(pass, fromBase64(locked.salt)),
			fromBase64(locked.data) as BufferSource,
		);
	} catch {
		throw new WrongKeyError("esa no es la clave de la copia");
	}
	const json = new TextDecoder().decode(
		await pipe(new Uint8Array(plain), new DecompressionStream("gzip")),
	);
	const parsed: unknown = JSON.parse(json);
	if (!Array.isArray(parsed)) return [];
	return parsed.flatMap((item) => {
		const doc = asChatDoc(item);
		return doc ? [doc] : [];
	});
}

const webIo: StorageIo = {
	async get() {
		const response = await fetch("/api/storage", { cache: "no-store" });
		if (!response.ok) throw new Error(`el servidor respondió ${response.status}`);
		return response.text();
	},
	async set(body) {
		const response = await fetch("/api/storage", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		if (!response.ok) throw new Error(`el servidor respondió ${response.status}`);
	},
};

function messagesIn(docs: readonly ChatDoc[]): number {
	return docs.reduce((sum, doc) => sum + doc.lines.length, 0);
}

class ChatVault {
	readonly web = typeof window !== "undefined" && isWebServer();
	busy = $state(false);
	/** What the last action did, to show under the buttons. */
	message = $state<string | null>(null);
	problem = $state<string | null>(null);
	/** The key kept on this phone ("" when none). The web never keeps it:
	 *  its storage is the server itself. */
	pass = $state(this.#readPass());

	#readPass(): string {
		if (typeof localStorage === "undefined" || this.web) return "";
		try {
			return localStorage.getItem(VAULT_PASS_KEY) ?? "";
		} catch {
			return "";
		}
	}

	/** The server can be reached with a key that may read its storage. */
	get available(): boolean {
		return this.web || (homeServer.configured && !homeServer.vault);
	}

	#io(): StorageIo {
		return this.web ? webIo : phoneIo(homeServer.url, homeServer.password);
	}

	async #remote(): Promise<string | null> {
		const all = JSON.parse(await this.#io().get()) as Record<string, unknown>;
		const value = all[VAULT_KEY];
		return typeof value === "string" && value !== "" ? value : null;
	}

	/** Keep (or forget, with "") the key on this phone. */
	remember(pass: string): void {
		this.pass = pass;
		if (this.web) return;
		try {
			if (pass === "") localStorage.removeItem(VAULT_PASS_KEY);
			else localStorage.setItem(VAULT_PASS_KEY, pass);
			localStorage.removeItem(SENT_KEY);
		} catch {
			/* kept for this session */
		}
	}

	/**
	 * Send the locked copy. What the server already has is opened first and
	 * joined in, so a copy made from another device is never lost; a copy
	 * locked with another key is left alone.
	 */
	async save(pass: string, { quiet = false } = {}): Promise<boolean> {
		if (this.busy || pass === "" || !this.available) return false;
		this.busy = true;
		if (!quiet) this.message = this.problem = null;
		try {
			const mine = await messageSearch.allDocs();
			const remote = await this.#remote();
			const joined = new Map(mine.map((doc) => [doc.id, doc]));
			if (remote !== null) {
				const theirs = await unlockChats(remote, pass);
				for (const doc of theirs)
					joined.set(doc.id, mergeChatDocs(joined.get(doc.id), doc));
			}
			const docs = [...joined.values()];
			await this.#io().set(
				JSON.stringify({ set: { [VAULT_KEY]: await lockChats(docs, pass) } }),
			);
			try {
				localStorage.setItem(SENT_KEY, String(messagesIn(mine)));
			} catch {
				/* sent again next time */
			}
			if (!quiet)
				this.message = `Copia guardada: ${docs.length} chats, ${messagesIn(docs)} mensajes.`;
			return true;
		} catch (error) {
			if (!quiet)
				this.problem =
					error instanceof WrongKeyError
						? "El servidor ya tiene una copia con otra clave. Usá esa clave; no la reemplacé."
						: `No se pudo guardar la copia: ${error instanceof Error ? error.message : String(error)}`;
			else console.warn("[chat-vault] copy not saved", error);
			return false;
		} finally {
			this.busy = false;
		}
	}

	/** After the chats were read again: refresh the copy if there is a key
	 *  on this phone and something new to send. Says nothing. */
	async autoSave(): Promise<void> {
		if (this.web || this.pass === "" || !this.available) return;
		try {
			const mine = await messageSearch.allDocs();
			if (localStorage.getItem(SENT_KEY) === String(messagesIn(mine))) return;
		} catch {
			return;
		}
		await this.save(this.pass, { quiet: true });
	}

	/** The button: bring the chats of the server's copy into this device. */
	async bring(pass: string): Promise<void> {
		if (this.busy || pass === "" || !this.available) return;
		this.busy = true;
		this.message = this.problem = null;
		try {
			const remote = await this.#remote();
			if (remote === null) {
				this.message = "El servidor todavía no tiene una copia de chats.";
				return;
			}
			const docs = await unlockChats(remote, pass);
			const added = await messageSearch.mergeDocs(docs);
			this.message =
				added === 0
					? `No había nada nuevo: los ${docs.length} chats de la copia ya estaban acá.`
					: `Listo: ${added} mensajes traídos (la copia tiene ${docs.length} chats).`;
		} catch (error) {
			this.problem =
				error instanceof WrongKeyError
					? "Esa no es la clave de la copia."
					: `No se pudieron traer: ${error instanceof Error ? error.message : String(error)}`;
		} finally {
			this.busy = false;
		}
	}
}

export const chatVault = new ChatVault();
