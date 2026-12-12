// Who you wrote to and never answered you, for the grid's filters
// "les hablé y nunca me contestaron" (and the same, but only when you also
// shared an album). Read from your own chats, so every device sees the same.
//
// - A reply is anything from them: a message, photo, video, audio, album…
//   or a tap.
// - Someone who answered at least once is never hidden, even if they stopped.
// - When in doubt (a long chat not read to the start), they are shown.

import { getReceivedTaps } from "$lib/api/interest/taps";
import { getAlbumShares, getMyAlbums } from "$lib/api/messaging/albums";
import { getConversations } from "$lib/api/messaging/conversations";
import { getConversationMessages } from "$lib/api/messaging/messages";

const STORAGE_KEY = "reply-status-v1";
const ALBUM_TYPES = new Set([
	"Album",
	"ExpiringAlbum",
	"ExpiringAlbumV2",
	"AlbumShare",
]);
// The inbox comes about 50 chats a page: 40 pages stopped short of the
// oldest chats of a long-time account, which then never got read.
const MAX_PAGES = 200;
const EVERY_MS = 30 * 60 * 1000;
/** A scan asked for by the grid is skipped when the last one is this fresh. */
const FRESH_MS = 2 * 60 * 1000;
/**
 * Set once a scan got to the end of what it had to read. Only then does a page
 * of the inbox with nothing new mean the older pages are known too.
 */
const FULL_PASS_KEY = "reply-status-full-pass-v2";
/** Passes in a row that may stay open because some chat could not be read. */
const MAX_FAILED_PASSES = 3;
const PAUSE_MS = 200;
/** Chats read at the same time. */
const CONCURRENCY = 4;

type Status = {
	/** Last chat activity when this was worked out. */
	at: number;
	wrote: boolean;
	replied: boolean;
	sharedAlbum: boolean;
	/** Who wrote the chat's first message (null: too long to tell). Missing
	 *  on entries saved before this was tracked: those get read again once. */
	first?: "us" | "them" | null;
	/** The newest message is ours (true) or theirs (false); null: no
	 *  message to tell. */
	lastFromUs?: boolean | null;
};

/** Pages read back to find who started a chat (a long one stays unknown). */
const FIRST_PAGES = 15;

function load(): Record<number, Status> {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		const parsed: unknown = raw ? JSON.parse(raw) : {};
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<number, Status>)
			: {};
	} catch {
		return {};
	}
}

const ALBUM_EVER_KEY = "album-shared-ever-v1";

function loadAlbumEver(): Set<number> {
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(ALBUM_EVER_KEY) ?? "[]",
		);
		return new Set(
			Array.isArray(parsed)
				? parsed.filter((id): id is number => typeof id === "number")
				: [],
		);
	} catch {
		return new Set();
	}
}

class ReplyStatus {
	#byProfile = $state.raw<Record<number, Status>>(
		typeof localStorage === "undefined" ? {} : load(),
	);
	#tappedMe = $state.raw<Set<number>>(new Set());
	/** Everyone we ever shared an album with (kept even after unsharing). */
	#albumSharedWith = $state.raw<Set<number>>(
		typeof localStorage === "undefined" ? new Set() : loadAlbumEver(),
	);
	scanning = $state(false);
	#ourProfileId: number | null = null;
	#started = false;
	#lastScanAt = 0;
	#failedPasses = 0;
	/** The running scan's own copy: what is noted meanwhile goes there too. */
	#working: Record<number, Status> | null = null;

	#fullPassDone(): boolean {
		try {
			return localStorage.getItem(FULL_PASS_KEY) === "1";
		} catch {
			return false;
		}
	}

	#setFullPassDone(done: boolean): void {
		try {
			if (done) localStorage.setItem(FULL_PASS_KEY, "1");
			else localStorage.removeItem(FULL_PASS_KEY);
		} catch {
			/* the next scan reads everything again */
		}
	}

	#set(profileId: number, status: Status): void {
		this.#byProfile = { ...this.#byProfile, [profileId]: status };
		if (this.#working) this.#working[profileId] = status;
		this.#persist();
	}

	/** Wrote to them, they never answered (no message, no tap). */
	unanswered(
		profileId: number,
		{ albumOnly }: { albumOnly: boolean },
	): boolean {
		const status = this.#byProfile[profileId];
		// Sharing an album counts as writing to them.
		const wrote =
			status?.wrote === true || this.#albumSharedWith.has(profileId);
		if (!status || !wrote || status.replied) return false;
		// Only once the chat was read (not just seen in the inbox).
		if (status.first === undefined) return false;
		if (this.#tappedMe.has(profileId)) return false;
		return !albumOnly || this.#hasAlbum(profileId);
	}

	/**
	 * We wrote to them at some point (a message, photo, album…), whether or not
	 * they answered. A chat whose last message is theirs counts once it was read.
	 */
	talkedTo(profileId: number): boolean {
		return (
			this.#byProfile[profileId]?.wrote === true ||
			this.#albumSharedWith.has(profileId)
		);
	}

	/** Shared one of our albums with them (live list, or seen in the chat). */
	#hasAlbum(profileId: number): boolean {
		return (
			this.#albumSharedWith.has(profileId) ||
			this.#byProfile[profileId]?.sharedAlbum === true
		);
	}

	/** Shared an album with them at some point (now or before). */
	hasSharedAlbum(profileId: number): boolean {
		return this.#hasAlbum(profileId);
	}

	/** Everyone we ever shared an album with. */
	sharedAlbumIds(): number[] {
		const ids = new Set(this.#albumSharedWith);
		for (const [id, status] of Object.entries(this.#byProfile))
			if (status.sharedAlbum) ids.add(Number(id));
		return [...ids];
	}

	#addAlbumShares(ids: Iterable<number>): void {
		const next = new Set(this.#albumSharedWith);
		for (const id of ids) next.add(id);
		if (next.size === this.#albumSharedWith.size) return;
		this.#albumSharedWith = next;
		try {
			localStorage.setItem(ALBUM_EVER_KEY, JSON.stringify([...next]));
		} catch {
			/* kept for this session */
		}
	}

	/** Who our albums are shared with right now, straight from Grindr. */
	async #loadAlbumShares(): Promise<void> {
		try {
			const { albums } = await getMyAlbums();
			const ids = new Set<number>();
			for (const album of albums) {
				try {
					const shares = await getAlbumShares(album.albumId);
					for (const id of shares.profileIds) ids.add(id);
				} catch {
					/* this album next round */
				}
			}
			this.#addAlbumShares(ids);
		} catch {
			/* keep the last list */
		}
	}

	/**
	 * Wrote to them (text and/or photos), never shared an album with them,
	 * and they never answered: the ones to try an album with.
	 */
	unansweredNoAlbum(profileId: number): boolean {
		const status = this.#byProfile[profileId];
		return (
			status !== undefined &&
			this.unanswered(profileId, { albumOnly: false }) &&
			!this.#hasAlbum(profileId)
		);
	}

	/** Everyone `unansweredNoAlbum` matches, wherever they are. */
	unansweredNoAlbumIds(): number[] {
		return Object.keys(this.#byProfile)
			.map(Number)
			.filter((id) => this.unansweredNoAlbum(id));
	}

	/** They wrote the chat's first message. */
	theyStarted(profileId: number): boolean {
		return this.#byProfile[profileId]?.first === "them";
	}

	theyStartedIds(): number[] {
		return Object.keys(this.#byProfile)
			.map(Number)
			.filter((id) => this.theyStarted(id));
	}

	/** Whose the last message is: ours (true), theirs (false), unknown (null). */
	lastFromUs(profileId: number): boolean | null {
		return this.#byProfile[profileId]?.lastFromUs ?? null;
	}

	/** The last message is ours: waiting for their answer. */
	waitingForReply(profileId: number): boolean {
		return this.#byProfile[profileId]?.lastFromUs === true;
	}

	waitingForReplyIds(): number[] {
		return Object.keys(this.#byProfile)
			.map(Number)
			.filter((id) => this.waitingForReply(id));
	}

	/** The last message is theirs: they spoke last. */
	theyWroteLast(profileId: number): boolean {
		return this.#byProfile[profileId]?.lastFromUs === false;
	}

	theyWroteLastIds(): number[] {
		return Object.keys(this.#byProfile)
			.map(Number)
			.filter((id) => this.theyWroteLast(id));
	}

	/** An album was just shared from here: they move to the album filter. */
	markSharedAlbum(profileId: number): void {
		const status = this.#byProfile[profileId];
		this.#set(profileId, {
			...status,
			at: status?.at ?? 0,
			wrote: true,
			replied: status?.replied ?? false,
			sharedAlbum: true,
		});
		this.#addAlbumShares([profileId]);
	}

	/**
	 * A message was just sent to them from here: the last word is ours, without
	 * waiting for the next scan (which still reads the chat: `at` is left as is).
	 */
	markSent(profileId: number): void {
		const status = this.#byProfile[profileId];
		this.#set(profileId, {
			...status,
			at: status?.at ?? 0,
			wrote: true,
			replied: status?.replied ?? false,
			sharedAlbum: status?.sharedAlbum ?? false,
			lastFromUs: true,
		});
	}

	/** Scan now unless one is running or the last one is recent enough. */
	scanIfStale(maxAgeMs = FRESH_MS): void {
		if (this.scanning || Date.now() - this.#lastScanAt < maxAgeMs) return;
		void this.scan();
	}

	/** Start keeping this up to date (once a filter that needs it is on). */
	start(ourProfileId: number): void {
		this.#ourProfileId = ourProfileId;
		if (this.#started) return;
		this.#started = true;
		void this.scan();
		setInterval(() => void this.scan(), EVERY_MS);
	}

	#persist(): void {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#byProfile));
		} catch {
			/* worked out again next time */
		}
	}

	async scan(): Promise<void> {
		const us = this.#ourProfileId;
		if (us === null || this.scanning) return;
		this.scanning = true;
		this.#lastScanAt = Date.now();
		try {
			try {
				const taps = await getReceivedTaps();
				this.#tappedMe = new Set(
					taps.profiles.map((profile) => profile.profileId),
				);
			} catch {
				/* keep the last list */
			}
			await this.#loadAlbumShares();
			const next = { ...this.#byProfile };
			this.#working = next;
			let changed = false;
			// Stopping at the first page with nothing new is only right when
			// an earlier scan got to the end; else older chats are unread yet.
			const mayStopEarly = this.#fullPassDone();
			let failed = false;
			let finished = false;
			for (let page = 1; page <= MAX_PAGES; page += 1) {
				const inbox = await getConversations({ page });
				let anyNew = false;
				// Whose the last message is comes with the inbox itself: use it
				// at once, for every chat, before the slow reading below.
				let quick = false;
				for (const entry of inbox.entries) {
					const other = entry.data.participants[0];
					const sender = entry.data.preview?.senderId;
					if (!other || typeof sender !== "number") continue;
					const fromUs = sender === us;
					const known = next[other.profileId];
					if (
						known?.lastFromUs === fromUs &&
						(fromUs || known.replied)
					)
						continue;
					next[other.profileId] = {
						at: known?.at ?? 0,
						wrote: (known?.wrote ?? false) || fromUs,
						replied: (known?.replied ?? false) || !fromUs,
						sharedAlbum: known?.sharedAlbum ?? false,
						first: known?.first,
						lastFromUs: fromUs,
					};
					quick = true;
				}
				if (quick) {
					this.#byProfile = { ...next };
					this.#persist();
				}
				// Saved as it goes (every few chats), not only when a whole
				// page of chats is done: the app may close before that.
				let unsaved = 0;
				const flush = () => {
					unsaved = 0;
					this.#byProfile = { ...next };
					this.#persist();
				};
				// Several chats at once (each worker takes the next one).
				const queue = [...inbox.entries];
				const readOne = async (entry: (typeof queue)[number]) => {
					const data = entry.data;
					const other = data.participants[0];
					if (!other) return;
					const known = next[other.profileId];
					if (
						known &&
						known.at >= data.lastActivityTimestamp &&
						known.first !== undefined
					)
						return;
					anyNew = true;
					// Who started it never changes once known.
					const needFirst = known?.first === undefined;
					try {
						// Once they answered, that never changes; unread
						// messages are theirs, so they answered.
						let replied =
							known?.replied === true || data.unreadCount > 0;
						let wrote = known?.wrote ?? false;
						let sharedAlbum = known?.sharedAlbum ?? false;
						let complete = false;
						let lastFromUs: boolean | undefined;
						let oldestSender: number | undefined;
						let pageKey: string | undefined;
						// Newest page first: it says whose the last message is.
						// Then read back until they answered (a few pages; if
						// unsure, they count as answered) and, the first time,
						// until the chat starts, to see who wrote first.
						const limit = needFirst ? FIRST_PAGES : 6;
						for (let turn = 0; turn < limit; turn += 1) {
							if (turn > 0 && replied && !needFirst) break;
							const messages = await getConversationMessages({
								conversationId: data.conversationId,
								pageKey,
							});
							for (const message of messages.messages) {
								if (lastFromUs === undefined && !message.unsent)
									lastFromUs = message.senderId === us;
								oldestSender = message.senderId;
								if (message.senderId === us) {
									wrote = true;
									if (ALBUM_TYPES.has(message.type))
										sharedAlbum = true;
								} else if (!message.unsent) {
									replied = true;
								}
							}
							const last = messages.messages.at(-1)?.messageId;
							if (last === undefined || last === pageKey) {
								complete = true;
								break;
							}
							pageKey = last;
							await new Promise((resolve) =>
								setTimeout(resolve, PAUSE_MS),
							);
						}
						let first = known?.first;
						if (needFirst) {
							if (!complete || oldestSender === undefined)
								first = null;
							else first = oldestSender === us ? "us" : "them";
						}
						next[other.profileId] = {
							at: data.lastActivityTimestamp,
							wrote,
							replied: replied || !complete,
							sharedAlbum,
							first,
							// The inbox says it best; else unread messages are
							// theirs; else the newest message read.
							lastFromUs:
								typeof data.preview?.senderId === "number"
									? data.preview.senderId === us
									: data.unreadCount > 0
										? false
										: (lastFromUs ?? null),
						};
						changed = true;
						if (++unsaved >= 5) flush();
					} catch {
						/* try again next round */
						failed = true;
					}
					await new Promise((resolve) =>
						setTimeout(resolve, PAUSE_MS),
					);
				};
				await Promise.all(
					Array.from({ length: CONCURRENCY }, async () => {
						for (
							let entry = queue.shift();
							entry;
							entry = queue.shift()
						)
							await readOne(entry);
					}),
				);
				if (changed) flush();
				// Newest first: a page with nothing new means the rest is known
				// (once everything was read at least one time).
				if (
					inbox.nextPage === null ||
					page === MAX_PAGES ||
					(!anyNew && mayStopEarly)
				) {
					finished = true;
					break;
				}
				// Going deeper: if the app closes now, the older pages may hold
				// chats nobody read, so the next scan must not stop early.
				if (anyNew) this.#setFullPassDone(false);
				else
					await new Promise((resolve) =>
						setTimeout(resolve, PAUSE_MS),
					);
			}
			if (finished) {
				// A chat that could not be read leaves the pass open, so the
				// next scan reads to the end again (a few times at most: one
				// that always fails must not cost a whole pass every round).
				if (failed) this.#failedPasses += 1;
				else this.#failedPasses = 0;
				this.#setFullPassDone(
					!failed || this.#failedPasses >= MAX_FAILED_PASSES,
				);
			}
		} catch (error) {
			console.error("[reply-status] scan failed", error);
		} finally {
			this.#working = null;
			this.scanning = false;
		}
	}
}

export const replyStatus = new ReplyStatus();
