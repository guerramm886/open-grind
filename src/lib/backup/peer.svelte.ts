// Phone to phone on the same Wi-Fi (no Home Assistant): one phone shows a QR,
// the other scans it and brings the photos and videos it does not have. The
// heavy lifting and the encryption live in Rust (src-tauri/src/peer.rs).
// Only photos and videos travel: never crossed people, phrases or chats, and
// nothing is ever deleted on either phone.

import { invoke, isTauri } from "@tauri-apps/api/core";

import { isWebServer } from "$lib/platform/os";
import { swipeDecisions } from "$lib/grid/swipe-decisions.svelte";
import {
	type ArchivedEntry,
	receivedArchive,
} from "$lib/received/archive.svelte";
import { homeServer } from "./home-server.svelte";
import { parseVaultQr } from "./vault-qr";

const MAX_FAILURES_IN_A_ROW = 5;

class PeerTransfer {
	readonly available =
		typeof window !== "undefined" && isTauri() && !isWebServer();

	// ------------------------------------------------------------- sharing
	/** QR text while this phone is sharing. */
	shareQr = $state<string | null>(null);
	shareCount = $state(0);
	shareProblem = $state<string | null>(null);

	async startSharing(): Promise<void> {
		this.shareProblem = null;
		try {
			await receivedArchive.ready;
			const entries = receivedArchive
				.storedEntries()
				.map(({ inGallery: _inGallery, ...plain }) => plain);
			this.shareCount = entries.length;
			this.shareQr = await invoke<string>("peer_share_start", {
				manifest: JSON.stringify({ entries }),
			});
		} catch (error) {
			this.shareQr = null;
			this.shareProblem = String(error);
		}
	}

	stopSharing(): void {
		this.shareQr = null;
		void invoke("peer_share_stop").catch(() => {});
	}

	// ----------------------------------------------------------- receiving
	phase = $state<null | "comparing" | "down" | "done">(null);
	total = $state(0);
	done = $state(0);
	failed = $state(0);
	skippedCrossed = $state(0);
	problem = $state<string | null>(null);
	#cancel = false;

	get busy(): boolean {
		return this.phase === "comparing" || this.phase === "down";
	}

	cancel(): void {
		this.#cancel = true;
	}

	/** The address that answered, for the screen. */
	connectedTo = $state<string | null>(null);

	async receive(urls: string[], key: string): Promise<void> {
		if (this.busy) return;
		this.#cancel = false;
		this.phase = "comparing";
		this.total = this.done = this.failed = this.skippedCrossed = 0;
		this.problem = null;
		this.connectedTo = null;
		try {
			await receivedArchive.ready;
			const url = await invoke<string>("peer_pick", { urls, key });
			this.connectedTo = url;
			const text = await invoke<string>("peer_manifest", { url, key });
			const parsed = JSON.parse(text) as { entries?: unknown };
			const all = (Array.isArray(parsed.entries) ? parsed.entries : [])
				.map((raw) => raw as ArchivedEntry)
				.filter(
					(entry) =>
						entry &&
						typeof entry.id === "string" &&
						typeof entry.fileName === "string" &&
						typeof entry.conversationId === "string",
				);
			const missing = all.filter(
				(entry) =>
					!receivedArchive.isArchived(entry.id) &&
					!receivedArchive.wasDeletedHere(entry.id),
			);
			// This phone's own crossed list decides; nothing of theirs is used.
			const down = missing
				.filter(
					(entry) =>
						!(
							entry.profileId !== null &&
							swipeDecisions.isNope(entry.profileId)
						),
				)
				.sort((a, b) => a.savedAt - b.savedAt);
			this.skippedCrossed = missing.length - down.length;
			this.total = down.length;
			this.phase = "down";
			let inARow = 0;
			for (const entry of down) {
				if (this.#cancel) break;
				try {
					const size = await invoke<number>("peer_get_item", {
						url,
						key,
						fileName: entry.fileName,
					});
					receivedArchive.adoptStored({ ...entry, inGallery: false }, size);
					inARow = 0;
				} catch (error) {
					this.failed += 1;
					inARow += 1;
					this.problem = String(error);
					console.error("[peer] receive", entry.fileName, error);
					if (inARow >= MAX_FAILURES_IN_A_ROW) break;
				}
				this.done += 1;
			}
		} catch (error) {
			this.problem = String(error);
		} finally {
			this.phase = "done";
		}
	}
}

export const peerTransfer = new PeerTransfer();

/** Whatever Baúl QR was scanned: another phone → copy from it now; Home
 *  Assistant → connect to it. Returns a message to show. */
export function useScannedQr(text: string): string {
	const qr = parseVaultQr(text);
	if (qr === null)
		return "Ese QR no es de Martins Grindr. Usá el que muestra el otro celular («Mostrar mi QR») o el Baúl de Home Assistant.";
	if (qr.kind === "phone") {
		void peerTransfer.receive(qr.urls, qr.key);
		return "QR leído. Buscando al otro celular en la red…";
	}
	const error = homeServer.connectWithQr(text);
	return error ?? "Conectado al Baúl de Home Assistant. Empieza a traer las fotos y videos.";
}
