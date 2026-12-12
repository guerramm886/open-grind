// "Más filtros": the switches shared by the grid and the chat list. Each list
// (and each device) keeps its own choice. "Ocultar…" switches combine; a
// "Mostrar solo…" one stands alone.

import { receivedArchive } from "$lib/received/archive.svelte";
import { replyStatus } from "./reply-status.svelte";

export const EXTRA_FILTERS = [
	"hideTalked",
	"hideSenders",
	"hideUnanswered",
	"hideUnansweredAlbum",
	"onlyUnansweredNoAlbum",
	"onlyPhotosAlbum",
	"onlyTheyStarted",
	"onlyWaiting",
	"onlyTheyWroteLast",
] as const;
export type ExtraFilter = (typeof EXTRA_FILTERS)[number];

export const SHOW_ONLY_FILTERS: readonly ExtraFilter[] = [
	"onlyUnansweredNoAlbum",
	"onlyPhotosAlbum",
	"onlyTheyStarted",
	"onlyWaiting",
	"onlyTheyWroteLast",
];

export const EXTRA_FILTER_GROUPS: {
	title: string;
	note: string;
	options: { name: ExtraFilter; label: string }[];
}[] = [
	{
		title: "Ocultar",
		note: "Se pueden prender varios a la vez.",
		options: [
			{
				name: "hideTalked",
				label: "Ocultar a los que ya les hablé alguna vez",
			},
			{
				name: "hideSenders",
				label: "Ocultar a los que ya me mandaron fotos",
			},
			{
				name: "hideUnanswered",
				label: "Ocultar a los que les hablé y nunca me contestaron",
			},
			{
				name: "hideUnansweredAlbum",
				label:
					"Ocultar a los que les hablé, les mandé álbum y nunca me contestaron",
			},
		],
	},
	{
		title: "Mostrar solo",
		note: "Al prender uno se apagan todos los demás.",
		options: [
			{
				name: "onlyUnansweredNoAlbum",
				label:
					"Mostrar solo a los que les hablé o les mandé fotos, sin álbum, y nunca me contestaron",
			},
			{
				name: "onlyPhotosAlbum",
				label:
					"Mostrar solo a los que les hablé, me mandaron fotos y les mostré mi álbum",
			},
			{
				name: "onlyTheyStarted",
				label: "Mostrar solo a los que me escribieron primero",
			},
			{
				name: "onlyWaiting",
				label:
					"Mostrar solo a los que el último mensaje es mío (espero respuesta)",
			},
			{
				name: "onlyTheyWroteLast",
				label:
					"Mostrar solo a los que el último mensaje es de ellos (no fui yo el último)",
			},
		],
	},
];

/** Talked, they sent photos, and we shared an album with them (ever). */
export function photosAndAlbum(profileId: number): boolean {
	return (
		replyStatus.hasSharedAlbum(profileId) &&
		(receivedArchive.sentByProfile(profileId)?.count ?? 0) > 0
	);
}

function read(key: string): Record<string, boolean> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, boolean>)
			: {};
	} catch {
		return {};
	}
}

export class ExtraFiltersState {
	readonly #key: string;
	on = $state<Record<ExtraFilter, boolean>>(
		Object.fromEntries(EXTRA_FILTERS.map((name) => [name, false])) as Record<
			ExtraFilter,
			boolean
		>,
	);

	constructor(storageKey: string) {
		this.#key = storageKey;
		if (typeof localStorage === "undefined") return;
		const saved = read(storageKey);
		for (const name of EXTRA_FILTERS) this.on[name] = saved[name] === true;
	}

	get activeCount(): number {
		return EXTRA_FILTERS.filter((name) => this.on[name]).length;
	}

	/** The "Mostrar solo…" switch that is on, if any. */
	get showOnly(): ExtraFilter | null {
		return SHOW_ONLY_FILTERS.find((name) => this.on[name]) ?? null;
	}

	/** Some switch on needs your chats read (all but "ya me mandaron fotos"). */
	get needsChats(): boolean {
		return EXTRA_FILTERS.some(
			(name) => name !== "hideSenders" && this.on[name],
		);
	}

	/**
	 * Turning on a "Mostrar solo…" switch turns everything else off; turning
	 * on any "Ocultar…" one turns the "Mostrar solo…" ones off.
	 */
	toggle(name: ExtraFilter): void {
		const on = !this.on[name];
		if (on) {
			const off: readonly ExtraFilter[] = SHOW_ONLY_FILTERS.includes(name)
				? EXTRA_FILTERS.filter((other) => other !== name)
				: SHOW_ONLY_FILTERS;
			for (const other of off) this.on[other] = false;
		}
		this.on[name] = on;
		try {
			localStorage.setItem(this.#key, JSON.stringify(this.on));
		} catch {
			/* kept for this session */
		}
	}

	/**
	 * Whether this person stays in the list with the switches that are on.
	 * `lastFromUs`, when the caller knows it (the chat list does, live from the
	 * inbox), wins over what the background scan saw.
	 */
	passes(profileId: number, live?: { lastFromUs: boolean | null }): boolean {
		const on = this.on;
		const lastFromUs =
			live && live.lastFromUs !== null
				? live.lastFromUs
				: replyStatus.lastFromUs(profileId);
		// Someone whose photos are saved here had a chat with us, even if that
		// chat is no longer in the inbox.
		if (
			on.hideTalked &&
			(replyStatus.talkedTo(profileId) ||
				(receivedArchive.sentByProfile(profileId)?.count ?? 0) > 0)
		)
			return false;
		if (
			on.hideSenders &&
			(receivedArchive.sentByProfile(profileId)?.count ?? 0) > 0
		)
			return false;
		if (
			on.hideUnanswered &&
			replyStatus.unanswered(profileId, { albumOnly: false })
		)
			return false;
		if (
			on.hideUnansweredAlbum &&
			replyStatus.unanswered(profileId, { albumOnly: true })
		)
			return false;
		if (on.onlyUnansweredNoAlbum && !replyStatus.unansweredNoAlbum(profileId))
			return false;
		if (on.onlyPhotosAlbum && !photosAndAlbum(profileId)) return false;
		if (on.onlyTheyStarted && !replyStatus.theyStarted(profileId))
			return false;
		if (on.onlyWaiting && lastFromUs !== true) return false;
		if (on.onlyTheyWroteLast && lastFromUs !== false) return false;
		return true;
	}

	/** Everyone the "Mostrar solo…" switch picks, wherever they are. */
	showOnlyIds(): number[] {
		switch (this.showOnly) {
			case "onlyUnansweredNoAlbum":
				return replyStatus.unansweredNoAlbumIds();
			case "onlyPhotosAlbum":
				return replyStatus.sharedAlbumIds().filter(photosAndAlbum);
			case "onlyTheyStarted":
				return replyStatus.theyStartedIds();
			case "onlyWaiting":
				return replyStatus.waitingForReplyIds();
			case "onlyTheyWroteLast":
				return replyStatus.theyWroteLastIds();
			default:
				return [];
		}
	}
}
