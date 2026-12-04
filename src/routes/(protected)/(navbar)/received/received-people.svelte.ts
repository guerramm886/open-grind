// Loads the inbox and keeps ONLY the people who sent you photos, videos or
// albums (incoming, not what you sent them). Each conversation is probed with a
// cheap detector; senders are revealed as they're confirmed. Sort and filters
// (favorites, age) apply on top.

import { accountScoped } from "$lib/api/account-caches";
import { getConversations } from "$lib/api/messaging/conversations";
import { getSharedAlbumsFeed } from "$lib/api/messaging/shared-albums-feed";
import { getProfile } from "$lib/api/users/profiles";
import { swipeDecisions } from "$lib/grid/swipe-decisions.svelte";
import { receivedArchive } from "$lib/received/archive.svelte";
import { conversationIdWith } from "$lib/received/favorite-albums";
import {
	archivableFromItem,
	detectReceivedMedia,
	loadReceivedMedia,
	saveProfilePhotos,
} from "$lib/received/received-media";
import type { Conversation } from "$lib/model/messaging/conversations";

export type ReceivedSort = "recent" | "distance";

export type Person = {
	conversationId: string;
	profileId: number;
	name: string;
	mediaHash: string | null;
	distance: number | null;
	favorite: boolean;
	lastActivity: number;
	/** Online while this is in the future (a stored boolean would go stale). */
	onlineUntil: number;
	hasAlbum: boolean;
	hasDirect: boolean;
	/** Has an album that is still stored on Grindr's side (counts to the limit). */
	albumInApi: boolean;
	/** When their newest photo/video/album was sent in the chat (0 = unknown). */
	mediaAt: number;
};

export function normalize(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function personFromConversation(entry: Conversation): Person | null {
	const data = entry.data;
	const other = data.participants[0];
	if (!other) return null;
	return {
		conversationId: data.conversationId,
		profileId: other.profileId,
		name: data.name,
		mediaHash: other.primaryMediaHash ?? null,
		distance: other.distanceMetres ?? null,
		favorite: data.favorite,
		lastActivity: data.lastActivityTimestamp,
		onlineUntil: other.onlineUntil ?? 0,
		hasAlbum: false,
		hasDirect: false,
		albumInApi: false,
		mediaAt: 0,
	};
}

function readRecord(key: string): Record<string, unknown> {
	try {
		const raw = localStorage.getItem(key);
		const value: unknown = raw ? JSON.parse(raw) : {};
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function writeRecord(key: string, value: Record<string, unknown>): void {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		/* storage full or unavailable */
	}
}

/** Whether this chat's person's profile photos are kept, read without
 *  starting the Recibidos scan (for the profile screen). */
export function profilePhotosKept(
	ourProfileId: number,
	conversationId: string,
): boolean {
	return conversationId in readRecord(`received-mutual-${ourProfileId}`);
}

/** A kept person's profile is looked at again at least this often. */
const PROFILE_RECHECK_MS = 24 * 60 * 60_000;
const PROFILE_PAUSE_MS = 1500;

const SCAN_CONCURRENCY = 4;
const TARGET_SENDERS = 18;
const MAX_PAGES = 10;

export class ReceivedPeople {
	/** Only confirmed senders. */
	senders = $state<Person[]>([]);
	scanning = $state(false);
	error = $state<Error | null>(null);
	hasMore = $state(true);

	sort = $state<ReceivedSort>("recent");
	favoritesOnly = $state(false);
	onlineOnly = $state(false);
	/** Only people with an album still stored on Grindr (the yellow light). */
	inApiOnly = $state(false);
	ageFilterOn = $state(false);
	ageMin = $state(18);
	ageMax = $state(99);
	/** Name filter typed in the search box (not remembered). */
	search = $state("");

	ages = $state<Record<number, number | null>>({});
	/** Distance read from the profile, for people whose chat didn't give one. */
	distances = $state<Record<number, number | null>>({});
	#distanceQueue: number[] = [];
	#distanceAsked = new Set<number>();
	#distanceWorkers = 0;
	// Conversations whose gallery loaded with no available sent content — hidden
	// from the grid, but re-checked on refresh (availability is dynamic).
	#empty = $state<Record<string, true>>({});

	readonly #ourProfileId: number;
	readonly #prefsKey: string;
	readonly #emptyKey: string;
	readonly #sendersKey: string;
	#page = 1;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- membership check, not reactive
	#seen = new Set<string>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- in-flight guard, not reactive
	#ageInFlight = new Set<number>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- once-per-session guard, not reactive
	#albumArchivedFor = new Set<string>();

	// People you had a back-and-forth chat with (conversationId → profileId).
	// Their profile photos are kept, like a sender's. Never shrinks: only
	// crossing someone out stops it (and deletes what was saved).
	#mutual: Record<string, number> = {};
	readonly #mutualKey: string;
	// When each kept person's profile was last checked for new photos, and the
	// main photo seen then (a change means they edited their profile).
	#profileChecks: Record<string, { at: number; hash: string | null }> = {};
	readonly #profileChecksKey: string;
	#profileQueue: {
		conversationId: string;
		profileId: number;
		hash: string | null;
		name?: string;
	}[] = [];
	// Main photo of each chat's person as the inbox last showed it.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not reactive
	#hashSeen = new Map<string, string | null>();
	// Chat activity when each non-sender conversation was last probed.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not reactive
	#probedActivity = new Map<string, number>();
	#profileRunning = false;

	constructor(ourProfileId: number) {
		this.#ourProfileId = ourProfileId;
		this.#prefsKey = `received-prefs-${ourProfileId}`;
		this.#emptyKey = `received-empty-${ourProfileId}`;
		this.#sendersKey = `received-senders-${ourProfileId}`;
		this.#mutualKey = `received-mutual-${ourProfileId}`;
		this.#profileChecksKey = `received-profile-checks-${ourProfileId}`;
		this.#loadPrefs();
		this.#loadEmpty();
		this.#loadSenders();
		this.#mutual = readRecord(this.#mutualKey) as Record<string, number>;
		this.#profileChecks = readRecord(this.#profileChecksKey) as Record<
			string,
			{ at: number; hash: string | null }
		>;
		// Fill in / refresh in the background; the cached list shows instantly.
		void this.scanMore();
		// People cached by an older version have no send date yet.
		void this.#recheck(this.senders.filter((p) => p.mediaAt === 0)).then(
			() => this.#syncSharedAlbums(),
		);
	}

	// Grindr's own list of albums shared with us. It finds people whose album
	// message is too far back in the chat for the scan to see (typical of an
	// album that was just unlocked by freeing a slot), and it is the truth
	// about who still has an album stored on Grindr (the yellow dot).
	async #syncSharedAlbums(): Promise<void> {
		let albums: Awaited<ReturnType<typeof getSharedAlbumsFeed>>;
		try {
			albums = await getSharedAlbumsFeed({ favoritesOnly: false });
		} catch (error) {
			console.error("[received] shared albums feed failed", error);
			return;
		}
		// An empty answer may just mean the feed isn't what we expect: don't
		// turn everyone's dot off because of it.
		if (albums.length === 0) return;
		const open = new Map<number, string | null>();
		for (const album of albums)
			if (album.viewable) open.set(album.ownerProfileId, album.ownerName);

		for (const person of this.senders)
			person.albumInApi = open.has(person.profileId);

		const cleared = { ...this.#empty };
		let emptyChanged = false;
		for (const [profileId, name] of open) {
			if (swipeDecisions.isNope(profileId)) continue;
			const conversationId = conversationIdWith({
				ourProfileId: this.#ourProfileId,
				profileId,
			});
			if (cleared[conversationId]) {
				delete cleared[conversationId];
				emptyChanged = true;
			}
			const known = this.senders.find(
				(p) => p.conversationId === conversationId,
			);
			if (known) {
				known.hasAlbum = true;
				void this.#archiveAlbums(known);
				continue;
			}
			const saved = receivedArchive
				.savedPeople()
				.find((entry) => entry.conversationId === conversationId);
			const person: Person = {
				conversationId,
				profileId,
				name: name ?? saved?.name ?? "",
				mediaHash: saved?.mediaHash ?? null,
				distance: null,
				favorite: false,
				lastActivity: 0,
				onlineUntil: 0,
				hasAlbum: true,
				hasDirect: false,
				albumInApi: true,
				mediaAt: saved?.lastSentAt ?? 0,
			};
			this.#seen.add(conversationId);
			this.senders.push(person);
			void this.#archiveAlbums(person);
		}
		if (emptyChanged) {
			this.#empty = cleared;
			this.#persistEmpty();
		}
		this.#persistSenders();
	}

	// Remember the scanned senders so reopening the app shows them at once
	// instead of probing every conversation again. A background scan then adds
	// any new ones.
	#loadSenders(): void {
		try {
			const raw = localStorage.getItem(this.#sendersKey);
			const list: unknown = raw ? JSON.parse(raw) : [];
			if (!Array.isArray(list)) return;
			const cached = list
				.filter(
					(person): person is Partial<Person> & Person =>
						typeof person === "object" &&
						person !== null &&
						typeof (person as Person).conversationId === "string" &&
						typeof (person as Person).profileId === "number",
				)
				.map(
					(person): Person => ({
						...person,
						onlineUntil:
							typeof person.onlineUntil === "number"
								? person.onlineUntil
								: 0,
						albumInApi:
							typeof person.albumInApi === "boolean"
								? person.albumInApi
								: person.hasAlbum,
						mediaAt:
							typeof person.mediaAt === "number" ? person.mediaAt : 0,
					}),
				);
			// Older versions could save someone twice; keep the first.
			const unique = new Set<string>();
			this.senders = cached.filter((person) => {
				if (unique.has(person.conversationId)) return false;
				unique.add(person.conversationId);
				return true;
			});
			// Don't re-probe people we already know; the scan looks for new ones.
			for (const person of cached) this.#seen.add(person.conversationId);
		} catch {
			/* ignore unreadable cache */
		}
	}

	#persistSenders(): void {
		try {
			localStorage.setItem(
				this.#sendersKey,
				JSON.stringify(this.senders),
			);
		} catch {
			/* storage full or unavailable */
		}
	}

	#loadEmpty(): void {
		try {
			const raw = localStorage.getItem(this.#emptyKey);
			const list: unknown = raw ? JSON.parse(raw) : [];
			if (Array.isArray(list)) {
				const next: Record<string, true> = {};
				for (const id of list)
					if (typeof id === "string") next[id] = true;
				this.#empty = next;
			}
		} catch {
			/* ignore */
		}
	}

	#persistEmpty(): void {
		try {
			localStorage.setItem(
				this.#emptyKey,
				JSON.stringify(Object.keys(this.#empty)),
			);
		} catch {
			/* ignore */
		}
	}

	/** Called by a person's gallery when it loads with no sent content. */
	markEmpty(conversationId: string): void {
		if (this.#empty[conversationId]) return;
		this.#empty = { ...this.#empty, [conversationId]: true };
		this.#persistEmpty();
	}

	/** Called by a person's gallery when it does have sent content. */
	markHasContent(conversationId: string): void {
		if (!this.#empty[conversationId]) return;
		const next = { ...this.#empty };
		delete next[conversationId];
		this.#empty = next;
		this.#persistEmpty();
	}

	/**
	 * Look for new people and re-check the known ones, WITHOUT emptying the
	 * list: nobody disappears while it works.
	 */
	refresh(): void {
		this.#empty = {};
		this.#persistEmpty();
		this.#page = 1;
		this.hasMore = true;
		this.error = null;
		void this.scanMore();
		// A refresh must also re-save albums that changed since last time.
		this.#albumArchivedFor.clear();
		void this.#recheck([...this.senders]).then(() =>
			this.#syncSharedAlbums(),
		);
	}

	// Update what a known person has (album still on Grindr, last send date).
	// Never removes anyone: a failed or empty check leaves the person as is.
	async #recheck(list: Person[]): Promise<void> {
		const queue = [...list];
		const worker = async () => {
			for (;;) {
				const person = queue.shift();
				if (!person) return;
				try {
					const kinds = await detectReceivedMedia({
						conversationId: person.conversationId,
						ourProfileId: this.#ourProfileId,
					});
					person.albumInApi = kinds.hasAlbum;
					if (kinds.mutual)
						this.#noteMutual(person.conversationId, person.profileId);
					if (kinds.hasAlbum) person.hasAlbum = true;
					if (kinds.hasDirect) person.hasDirect = true;
					if (kinds.mediaAt > 0) person.mediaAt = kinds.mediaAt;
				} catch {
					/* keep what we knew */
				}
			}
		};
		await Promise.all(
			Array.from({ length: SCAN_CONCURRENCY }, () => worker()),
		);
		this.#persistSenders();
	}

	/** Called by a person's gallery with what it just saw live. */
	noteGallery(
		conversationId: string,
		seen: { albumInApi: boolean; mediaAt: number },
	): void {
		const person = this.senders.find(
			(p) => p.conversationId === conversationId,
		);
		if (!person) return;
		if (
			person.albumInApi === seen.albumInApi &&
			(seen.mediaAt === 0 || person.mediaAt === seen.mediaAt)
		)
			return;
		person.albumInApi = seen.albumInApi;
		if (seen.mediaAt > 0) person.mediaAt = seen.mediaAt;
		this.#persistSenders();
	}

	// The instance is account-scoped (survives navigation), and prefs are also
	// mirrored to localStorage so the chosen sort/filters outlast a restart.
	#loadPrefs(): void {
		try {
			const raw = localStorage.getItem(this.#prefsKey);
			if (!raw) return;
			const p = JSON.parse(raw) as Partial<{
				sort: ReceivedSort;
				favoritesOnly: boolean;
				onlineOnly: boolean;
				inApiOnly: boolean;
				ageFilterOn: boolean;
				ageMin: number;
				ageMax: number;
			}>;
			if (p.sort === "recent" || p.sort === "distance")
				this.sort = p.sort;
			if (typeof p.favoritesOnly === "boolean")
				this.favoritesOnly = p.favoritesOnly;
			if (typeof p.onlineOnly === "boolean")
				this.onlineOnly = p.onlineOnly;
			if (typeof p.inApiOnly === "boolean") this.inApiOnly = p.inApiOnly;
			if (typeof p.ageFilterOn === "boolean")
				this.ageFilterOn = p.ageFilterOn;
			if (typeof p.ageMin === "number") this.ageMin = p.ageMin;
			if (typeof p.ageMax === "number") this.ageMax = p.ageMax;
		} catch {
			/* ignore unreadable prefs */
		}
	}

	savePrefs(): void {
		try {
			localStorage.setItem(
				this.#prefsKey,
				JSON.stringify({
					sort: this.sort,
					favoritesOnly: this.favoritesOnly,
					onlineOnly: this.onlineOnly,
					inApiOnly: this.inApiOnly,
					ageFilterOn: this.ageFilterOn,
					ageMin: this.ageMin,
					ageMax: this.ageMax,
				}),
			);
		} catch {
			/* storage unavailable */
		}
	}

	destroy(): void {
		/* nothing to tear down; kept for accountScoped */
	}

	/** Load and probe pages until enough senders are found or the inbox ends. */
	async scanMore(): Promise<void> {
		if (this.scanning || !this.hasMore) return;
		this.scanning = true;
		try {
			let pages = 0;
			const start = this.senders.length;
			while (
				this.hasMore &&
				pages < MAX_PAGES &&
				this.senders.length - start < TARGET_SENDERS
			) {
				await this.#loadAndProbePage();
				pages += 1;
			}
		} catch (error) {
			this.error =
				error instanceof Error ? error : new Error(String(error));
		} finally {
			this.scanning = false;
		}
	}

	async #loadAndProbePage(): Promise<void> {
		const result = await getConversations({ page: this.#page });
		this.hasMore = result.nextPage !== null;
		this.#page = result.nextPage ?? this.#page;

		const candidates: Person[] = [];
		for (const entry of result.entries) {
			const person = personFromConversation(entry);
			if (!person) continue;
			this.#hashSeen.set(person.conversationId, person.mediaHash);
			// Someone whose photos are kept changed their main photo: save the
			// new one (the old one stays saved).
			if (
				this.isMutual(person.conversationId) ||
				this.senders.some((p) => p.conversationId === person.conversationId)
			)
				this.#keepProfilePhotos(person);
			if (this.#seen.has(person.conversationId)) {
				// Already known: just freshen what changes over time.
				const known = this.senders.find(
					(p) => p.conversationId === person.conversationId,
				);
				if (known) {
					known.name = person.name;
					known.mediaHash = person.mediaHash;
					known.distance = person.distance;
					known.favorite = person.favorite;
					known.lastActivity = person.lastActivity;
					known.onlineUntil = person.onlineUntil;
					continue;
				}
				// Not a sender yet, but the chat moved since we looked (a reply,
				// new photos): look again.
				const probedAt = this.#probedActivity.get(person.conversationId);
				if (probedAt === undefined || person.lastActivity <= probedAt)
					continue;
			}
			this.#seen.add(person.conversationId);
			this.#probedActivity.set(person.conversationId, person.lastActivity);
			candidates.push(person);
		}
		await this.#probe(candidates);
		this.error = null;
		this.#persistSenders();
	}

	async #probe(candidates: Person[]): Promise<void> {
		const queue = [...candidates];
		const worker = async () => {
			for (;;) {
				const person = queue.shift();
				if (!person) return;
				try {
					const kinds = await detectReceivedMedia({
						conversationId: person.conversationId,
						ourProfileId: this.#ourProfileId,
					});
					// A back-and-forth chat: keep their profile photos from now on.
					if (kinds.mutual) {
						this.#noteMutual(person.conversationId, person.profileId);
						this.#keepProfilePhotos(person);
					}
					if (kinds.hasAlbum || kinds.hasDirect) {
						person.hasAlbum = kinds.hasAlbum;
						person.hasDirect = kinds.hasDirect;
						person.albumInApi = kinds.hasAlbum;
						person.mediaAt = kinds.mediaAt;
						// The shared-albums sync may have added them meanwhile.
						const known = this.senders.find(
							(p) => p.conversationId === person.conversationId,
						);
						if (known) {
							known.hasAlbum ||= kinds.hasAlbum;
							known.hasDirect ||= kinds.hasDirect;
							known.mediaAt = Math.max(known.mediaAt, kinds.mediaAt);
							continue;
						}
						this.senders.push(person);
						// Albums get locked by Grindr's 5-album limit, so save a
						// copy as soon as we see one, before it disappears.
						if (kinds.hasAlbum) void this.#archiveAlbums(person);
					}
				} catch {
					/* skip unreadable conversations */
				}
			}
		};
		await Promise.all(
			Array.from({ length: SCAN_CONCURRENCY }, () => worker()),
		);
	}

	// Keep a copy of everything this person sent (photos and videos, chat and
	// albums) while it's still viewable, without having to open their
	// Recibidos. One person at a time, in the background.
	#archiveAlbums(person: Person): Promise<void> {
		if (swipeDecisions.isNope(person.profileId)) return Promise.resolve();
		const mark = Math.max(person.mediaAt, person.lastActivity);
		const done = this.#archivedMark.get(person.conversationId);
		if (this.#albumArchivedFor.has(person.conversationId) && done !== undefined && done >= mark)
			return Promise.resolve();
		this.#albumArchivedFor.add(person.conversationId);
		this.#archivedMark.set(person.conversationId, mark);
		if (!this.#archiveQueue.some((p) => p.conversationId === person.conversationId))
			this.#archiveQueue.push(person);
		if (!this.#archiveRunning) void this.#drainArchive();
		return Promise.resolve();
	}

	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not reactive
	#archivedMark = new Map<string, number>();
	#archiveQueue: Person[] = [];
	#archiveRunning = false;

	async #drainArchive(): Promise<void> {
		this.#archiveRunning = true;
		try {
			for (let person = this.#archiveQueue.shift(); person; person = this.#archiveQueue.shift()) {
				if (swipeDecisions.isNope(person.profileId)) continue;
				try {
					const { items } = await loadReceivedMedia({
						conversationId: person.conversationId,
						ourProfileId: this.#ourProfileId,
					});
					const keep = items.filter(
						(item) => item.available && item.rawUrl !== "",
					);
					// Everyone here sent something, so their profile photos are
					// kept too, even once what they sent is no longer viewable.
					const missing = keep.filter(
						(item) => !receivedArchive.isArchived(item.id),
					);
					if (missing.length === 0) continue;
					receivedArchive.notePerson(person.conversationId, {
						name: person.name,
						mediaHash: person.mediaHash,
						lastActivity: person.mediaAt > 0 ? person.mediaAt : undefined,
					});
					await receivedArchive.saveMany(missing.map(archivableFromItem));
				} catch {
					// Try this person again on the next pass.
					this.#albumArchivedFor.delete(person.conversationId);
				}
				// Let the app (and Grindr) breathe between people.
				await new Promise((resolve) => setTimeout(resolve, 1500));
			}
		} finally {
			this.#archiveRunning = false;
		}
	}

	/** You and this chat's person both wrote: their profile photos are kept. */
	isMutual(conversationId: string): boolean {
		return conversationId in this.#mutual;
	}

	#noteMutual(conversationId: string, profileId: number): void {
		if (this.#mutual[conversationId] === profileId) return;
		this.#mutual = { ...this.#mutual, [conversationId]: profileId };
		writeRecord(this.#mutualKey, this.#mutual);
	}

	/**
	 * Save this person's profile photos (new ones only) if it's their first
	 * time, their main photo changed, or a day passed since the last look.
	 */
	#keepProfilePhotos(person: {
		conversationId: string;
		profileId: number;
		mediaHash: string | null;
		name?: string;
	}): void {
		if (swipeDecisions.isNope(person.profileId)) return;
		const last = this.#profileChecks[person.conversationId];
		const due =
			last === undefined ||
			Date.now() - last.at >= PROFILE_RECHECK_MS ||
			(person.mediaHash !== null && person.mediaHash !== last.hash);
		if (!due) return;
		if (this.#profileQueue.some((p) => p.conversationId === person.conversationId))
			return;
		this.#profileQueue.push({
			conversationId: person.conversationId,
			profileId: person.profileId,
			hash: person.mediaHash,
			name: person.name,
		});
		if (!this.#profileRunning) void this.#drainProfiles();
	}

	/**
	 * "Guardar todas sus fotos" on a profile: save every photo they show now
	 * and keep saving the ones they add, like for a back-and-forth chat.
	 * Returns how many were newly saved; throws if some couldn't be saved.
	 */
	async keepProfileNow(person: {
		conversationId: string;
		profileId: number;
		name: string | null;
	}): Promise<number> {
		this.#noteMutual(person.conversationId, person.profileId);
		const saved = await saveProfilePhotos(person);
		this.#profileChecks = {
			...this.#profileChecks,
			[person.conversationId]: {
				at: Date.now(),
				hash: this.#hashSeen.get(person.conversationId) ?? null,
			},
		};
		writeRecord(this.#profileChecksKey, this.#profileChecks);
		return saved;
	}

	async #drainProfiles(): Promise<void> {
		this.#profileRunning = true;
		try {
			for (let job = this.#profileQueue.shift(); job; job = this.#profileQueue.shift()) {
				if (swipeDecisions.isNope(job.profileId)) continue;
				try {
					await saveProfilePhotos({
						conversationId: job.conversationId,
						profileId: job.profileId,
						name: job.name,
					});
					this.#profileChecks = {
						...this.#profileChecks,
						[job.conversationId]: { at: Date.now(), hash: job.hash },
					};
					writeRecord(this.#profileChecksKey, this.#profileChecks);
				} catch {
					/* profile unreadable now; tried again on a later pass */
				}
				await new Promise((resolve) => setTimeout(resolve, PROFILE_PAUSE_MS));
			}
		} finally {
			this.#profileRunning = false;
		}
	}

	#backgroundStarted = false;

	/**
	 * Keep everything everyone sent saved, without opening each Recibidos:
	 * go through the whole inbox once, then every half hour look for new
	 * messages (chats whose last activity moved) and save what is new.
	 */
	startBackgroundArchive(): void {
		if (this.#backgroundStarted) return;
		this.#backgroundStarted = true;
		const pass = async () => {
			try {
				while (this.scanning) await new Promise((r) => setTimeout(r, 2000));
				this.#page = 1;
				this.hasMore = true;
				for (let rounds = 0; this.hasMore && rounds < 100; rounds += 1) {
					if (this.scanning) {
						await new Promise((r) => setTimeout(r, 2000));
						continue;
					}
					await this.scanMore();
					if (this.error) break;
				}
			} catch {
				/* next pass */
			}
			for (const person of this.senders) {
				void this.#archiveAlbums(person);
				this.#keepProfilePhotos(person);
			}
			const senderIds = new Set(this.senders.map((p) => p.conversationId));
			for (const [conversationId, profileId] of Object.entries(this.#mutual)) {
				if (senderIds.has(conversationId)) continue;
				this.#keepProfilePhotos({
					conversationId,
					profileId,
					mediaHash: this.#hashSeen.get(conversationId) ?? null,
				});
			}
		};
		setTimeout(() => void pass(), 20_000);
		setInterval(() => void pass(), 30 * 60_000);
	}

	/** Read this person's distance from their profile (a few at a time). */
	ensureDistance(profileId: number): void {
		if (this.#distanceAsked.has(profileId)) return;
		this.#distanceAsked.add(profileId);
		this.#distanceQueue.push(profileId);
		while (this.#distanceWorkers < 3 && this.#distanceQueue.length > 0) {
			this.#distanceWorkers += 1;
			void (async () => {
				for (
					let id = this.#distanceQueue.shift();
					id !== undefined;
					id = this.#distanceQueue.shift()
				) {
					let distance: number | null = null;
					try {
						const profile = await getProfile(id);
						distance = profile.distance ?? null;
						if (!(id in this.ages))
							this.ages = { ...this.ages, [id]: profile.age };
					} catch {
						/* unknown: stays at the end */
					}
					this.distances = { ...this.distances, [id]: distance };
				}
				this.#distanceWorkers -= 1;
			})();
		}
	}

	distanceOf(person: Person): number | null {
		return person.distance ?? this.distances[person.profileId] ?? null;
	}

	ensureAge(profileId: number): void {
		if (profileId in this.ages || this.#ageInFlight.has(profileId)) return;
		this.#ageInFlight.add(profileId);
		void getProfile(profileId)
			.then((profile) => {
				this.ages = { ...this.ages, [profileId]: profile.age };
			})
			.catch(() => {
				this.ages = { ...this.ages, [profileId]: null };
			})
			.finally(() => this.#ageInFlight.delete(profileId));
	}

	/** Everyone shown, with the name search applied. */
	get visible(): Person[] {
		const query = normalize(this.search.trim());
		const list = this.visibleUnsearched;
		return query === ""
			? list
			: list.filter((p) => normalize(p.name).includes(query));
	}

	/** Everyone shown by the filters and sort, before the name search. */
	get visibleUnsearched(): Person[] {
		// Crossed-out people are hidden everywhere, like a block; so are people
		// confirmed to have no available content.
		// One tile per conversation: the grid is keyed by it, and a repeated
		// sender (two scans racing, or an old cache) made the whole Recibidos
		// screen fail to render ("each_key_duplicate").
		const seen = new Set<string>();
		let list = this.senders.filter((p) => {
			if (seen.has(p.conversationId)) return false;
			seen.add(p.conversationId);
			return (
				!swipeDecisions.isNope(p.profileId) && !this.#empty[p.conversationId]
			);
		});
		const listed = new Set(list.map((p) => p.conversationId));
		// Keep anyone whose media we've saved locally, even if Grindr locked
		// their album or they vanished — otherwise you'd lose access to photos
		// you already have. Merge them in if the live scan didn't surface them.
		for (const saved of receivedArchive.savedPeople()) {
			if (saved.profileId === null) continue;
			if (swipeDecisions.isNope(saved.profileId)) continue;
			if (listed.has(saved.conversationId)) continue;
			listed.add(saved.conversationId);
			list.push({
				conversationId: saved.conversationId,
				profileId: saved.profileId,
				name: saved.name ?? "",
				mediaHash: saved.mediaHash,
				distance: null,
				favorite: false,
				lastActivity: 0,
				onlineUntil: 0,
				hasAlbum: saved.hasAlbum,
				hasDirect: saved.hasDirect,
				albumInApi: false,
				// When it was sent, never when it was saved; unknown sorts last.
				mediaAt: saved.lastSentAt || (saved.lastActivity ?? 0),
			});
		}
		if (this.favoritesOnly) list = list.filter((p) => p.favorite);
		if (this.inApiOnly) list = list.filter((p) => p.albumInApi);
		if (this.onlineOnly) {
			const now = Date.now();
			list = list.filter((p) => p.onlineUntil > now);
		}
		if (this.ageFilterOn) {
			for (const p of list) this.ensureAge(p.profileId);
			list = list.filter((p) => {
				const age = this.ages[p.profileId];
				return (
					age !== null &&
					age !== undefined &&
					age >= this.ageMin &&
					age <= this.ageMax
				);
			});
		}
		const sorted = [...list];
		if (this.sort === "distance") {
			// People whose chat gave no distance: read it from their profile.
			for (const p of sorted)
				if (p.distance === null) this.ensureDistance(p.profileId);
			sorted.sort((a, b) => {
				const da = this.distanceOf(a);
				const db = this.distanceOf(b);
				if (da === null && db === null) return 0;
				if (da === null) return 1;
				if (db === null) return -1;
				return da - db;
			});
		} else {
			// By when they SENT the media, not by chat activity or save time.
			const key = (p: Person) => p.mediaAt || p.lastActivity;
			sorted.sort((a, b) => key(b) - key(a));
		}
		return sorted;
	}
}

// Account-scoped so the scanned senders and the chosen sort/filters survive
// navigating into a profile and back.
export const getReceivedPeople = accountScoped(
	(profileId) => new ReceivedPeople(profileId),
);
