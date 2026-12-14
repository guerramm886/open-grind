// Queue of photo searches (Gemini). Searches run one at a time, survive leaving
// the screen or the app (on Android a foreground service keeps the process
// alive) and resume where they left off if the app gets closed mid-search.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "svelte-sonner";

import {
	DESCRIBE_BATCH,
	geminiDescribeBatch,
	geminiPickFromNotes,
	TEXT_BATCH,
	type VisionCandidate,
} from "./gemini-search.svelte";
import { photoFichas } from "./photo-fichas.svelte";

/** Profiles per step while some still need their photos looked at. */
const DESCRIBE_STEP = DESCRIBE_BATCH * 4;
/** Profiles per step on a second try. */
const RETRY_STEP = 4;

type StepResult = {
	matches: number[];
	/** Ids nobody could look at or check in this step. */
	unanswered: number[];
	fatal: boolean;
	rateLimited: boolean;
};

const STORAGE = "vision-queue-v1";
// Finished searches kept around so their results can be reopened.
const KEEP_FINISHED = 8;

export type VisionJobStatus =
	| "queued"
	| "running"
	| "done"
	| "error"
	// Gemini ran out of quota: what is left waits for "Seguir".
	| "paused";

export type VisionJob = {
	id: string;
	query: string;
	status: VisionJobStatus;
	/** Photos still to look at; emptied once the search finishes. */
	candidates: VisionCandidate[];
	done: number;
	total: number;
	matches: number[];
	/** Some photos couldn't be analysed. */
	failed: boolean;
	createdAt: number;
	/** Overview search over the grid thumbnails (asked from the bubble). */
	thumbs?: boolean;
	/** Ids already put back in line once because nobody looked at them. */
	retried?: number[];
	/** 2 = matched by reading the notes. Older results came from a looser
	 *  look at the photos and are not kept. */
	v?: number;
	/** Paused because what is left needs photos looked at and the phone is
	 *  on mobile data; carries on by itself with Wi-Fi. */
	waitingWifi?: boolean;
};

type Connection = EventTarget & { type?: string };

function connection(): Connection | null {
	if (typeof navigator === "undefined") return null;
	return (navigator as { connection?: Connection }).connection ?? null;
}

/** Looking at photos downloads and sends a lot (hundreds of MB over a few
 *  thousand profiles), so it only happens off mobile data. A connection the
 *  system does not name (desktop, web) counts as fine. */
export function onMobileData(): boolean {
	return connection()?.type === "cellular";
}

function queryKey(query: string): string {
	return query.trim().toLocaleLowerCase();
}

function isPending(job: VisionJob): boolean {
	return job.status === "queued" || job.status === "running";
}

function load(): VisionJob[] {
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(STORAGE) ?? "[]",
		);
		if (!Array.isArray(parsed)) return [];
		return (parsed as VisionJob[])
			.filter(
				(job) =>
					typeof job?.id === "string" &&
					typeof job.query === "string" &&
					Array.isArray(job.candidates) &&
					Array.isArray(job.matches),
			)
			.flatMap((job): VisionJob[] => {
				if (job.v === 2) return [job];
				// A search from before the notes: its matches were too loose.
				// If its list of people is still here it starts over (quick:
				// only the notes are read); a finished one has no list left.
				if (job.candidates.length === 0) return [];
				const people = [
					...new Map(
						job.candidates.map((candidate) => [
							candidate.id,
							candidate,
						]),
					).values(),
				];
				return [
					{
						...job,
						status: "queued",
						candidates: people,
						done: 0,
						total: people.length,
						matches: [],
						retried: [],
						failed: false,
						v: 2,
					},
				];
			});
	} catch {
		return [];
	}
}

function keepAlive(command: string, args: Record<string, unknown>): void {
	if (!isTauri()) return;
	void invoke(command, args).catch((error: unknown) =>
		console.error("[vision-queue] keep-alive", error),
	);
}

class VisionQueue {
	jobs = $state.raw<VisionJob[]>(load());
	#pumping = false;

	constructor() {
		// Pick up whatever was pending when the app was last closed.
		if (this.jobs.some(isPending)) queueMicrotask(() => void this.#pump());
		queueMicrotask(() => this.#resumeWithWifi());
		connection()?.addEventListener("change", () => this.#resumeWithWifi());
	}

	/** Back on Wi-Fi: the searches that were waiting for it carry on. */
	#resumeWithWifi(): void {
		if (onMobileData()) return;
		for (const job of this.jobs)
			if (job.status === "paused" && job.waitingWifi) this.resume(job.id);
	}

	get pendingCount(): number {
		return this.jobs.filter(isPending).length;
	}

	/** Whether a search for this text is already queued or running. */
	isPending(query: string): boolean {
		const key = queryKey(query);
		return this.jobs.some(
			(job) => isPending(job) && queryKey(job.query) === key,
		);
	}

	/** Profile ids matched so far for this text, or null if never searched. */
	matchesFor(query: string): ReadonlySet<number> | null {
		const key = queryKey(query);
		if (key === "") return null;
		const job = this.jobs.find((item) => queryKey(item.query) === key);
		return job ? new Set(job.matches) : null;
	}

	enqueue({
		query,
		candidates,
		thumbs = false,
	}: {
		query: string;
		candidates: VisionCandidate[];
		thumbs?: boolean;
	}): "added" | "duplicate" | "nothing" {
		const text = query.trim();
		if (text === "") return "nothing";
		if (this.isPending(text)) return "duplicate";
		if (candidates.length === 0) return "nothing";
		const key = queryKey(text);
		const job: VisionJob = {
			id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
			query: text,
			status: "queued",
			candidates,
			done: 0,
			total: candidates.length,
			matches: [],
			failed: false,
			createdAt: Date.now(),
			thumbs,
			v: 2,
		};
		// A new search for the same text replaces its old result.
		this.#set([
			...this.jobs.filter((item) => queryKey(item.query) !== key),
			job,
		]);
		void this.#pump();
		return "added";
	}

	/** Carry on with a search that stopped for lack of quota. */
	resume(id: string): void {
		const job = this.#get(id);
		if (!job || job.status !== "paused") return;
		this.#patch(id, { status: "queued", waitingWifi: false });
		void this.#pump();
	}

	/** Cancel a running/queued search, or drop a finished one. */
	remove(id: string): void {
		this.#set(this.jobs.filter((job) => job.id !== id));
	}

	#get(id: string): VisionJob | undefined {
		return this.jobs.find((job) => job.id === id);
	}

	#patch(id: string, patch: Partial<VisionJob>): void {
		this.#set(
			this.jobs.map((job) =>
				job.id === id ? { ...job, ...patch } : job,
			),
		);
	}

	#set(jobs: VisionJob[]): void {
		const finished = jobs.filter((job) => !isPending(job));
		const drop = new Set(
			finished
				.slice(0, Math.max(0, finished.length - KEEP_FINISHED))
				.map((job) => job.id),
		);
		this.jobs = jobs.filter((job) => !drop.has(job.id));
		try {
			localStorage.setItem(STORAGE, JSON.stringify(this.jobs));
		} catch {
			/* storage unavailable or full: the queue still works in memory */
		}
	}

	async #pump(): Promise<void> {
		if (this.#pumping) return;
		this.#pumping = true;
		const finished: string[] = [];
		try {
			for (;;) {
				const job =
					this.jobs.find((item) => item.status === "running") ??
					this.jobs.find((item) => item.status === "queued");
				if (!job) break;
				const summary = await this.#run(job.id);
				if (summary) finished.push(summary);
			}
		} finally {
			this.#pumping = false;
			// Only notify outside the app; inside it the toast already told.
			const away =
				typeof document !== "undefined" &&
				document.visibilityState === "hidden";
			keepAlive("search_keepalive_release", {
				doneText:
					away && finished.length > 0 ? finished.join("\n") : null,
			});
		}
	}

	// One step of a search: write the missing notes, then ask which notes
	// fit. Notes are saved as they come, so a search that stops halfway (no
	// quota, app closed) never pays for the same photos twice.
	async #lookAt(
		id: string,
		query: string,
		batch: VisionCandidate[],
		describe: boolean,
	): Promise<StepResult> {
		const shouldStop = () => !this.#get(id);
		const result: StepResult = {
			matches: [],
			unanswered: [],
			fatal: false,
			rateLimited: false,
		};
		const missing = describe
			? batch.filter((candidate) => !photoFichas.has(candidate.mediaHash))
			: [];
		for (let start = 0; start < missing.length; start += DESCRIBE_BATCH) {
			const group = missing.slice(start, start + DESCRIBE_BATCH);
			const described = await geminiDescribeBatch({
				batch: group,
				shouldStop,
			});
			photoFichas.save(
				group.flatMap((candidate): [string, string][] => {
					const text = described.descriptions.get(candidate.id);
					return text ? [[candidate.mediaHash, text]] : [];
				}),
			);
			if (described.fatal || described.rateLimited || shouldStop())
				return {
					...result,
					fatal: described.fatal,
					rateLimited: described.rateLimited,
				};
		}
		const notes: { id: number; text: string }[] = [];
		for (const candidate of batch) {
			const text = photoFichas.get(candidate.mediaHash);
			if (text === null) result.unanswered.push(candidate.id);
			else notes.push({ id: candidate.id, text });
		}
		const picked = await geminiPickFromNotes({ query, notes, shouldStop });
		if (!picked.answered)
			result.unanswered.push(...notes.map((note) => note.id));
		return {
			matches: picked.matches,
			unanswered: result.unanswered,
			fatal: picked.fatal,
			rateLimited: picked.rateLimited,
		};
	}

	// Runs one search to the end. Returns a one-line summary when it finished
	// (not when it was cancelled).
	async #run(id: string): Promise<string | null> {
		this.#patch(id, { status: "running" });
		await photoFichas.ready;
		for (;;) {
			const job = this.#get(id);
			if (!job) return null;
			if (job.done >= job.candidates.length) break;
			const waiting = this.pendingCount - 1;
			keepAlive("search_keepalive_hold", {
				text:
					`«${job.query}» · ${Math.min(job.done, job.total)}/${job.total}` +
					(waiting > 0 ? ` · ${waiting} en cola` : ""),
			});
			// Profiles with no note yet get their photos looked at (once, a
			// few per request); then the notes of the whole step are read in
			// one text request. Second tries go a few at a time: a photo
			// Gemini refuses must not take many neighbours down again.
			let rest = job.candidates.slice(job.done);
			// On mobile data no photo is looked at: the people who already
			// have a note (even an older one) go first, and the search waits
			// for Wi-Fi once only the others are left.
			const describe = !onMobileData();
			if (!describe) {
				const noted = rest.filter(
					(candidate) => photoFichas.get(candidate.mediaHash) !== null,
				);
				if (noted.length === 0) {
					this.#patch(id, { status: "paused", waitingWifi: true });
					toast.warning(
						`«${job.query}» quedó en pausa: lo que falta necesita mirar fotos y eso se hace solo con Wi-Fi. Sigue sola al conectarte.`,
					);
					return `«${job.query}»: en pausa hasta tener Wi-Fi`;
				}
				if (noted.length < rest.length) {
					const waiting = rest.filter(
						(candidate) =>
							photoFichas.get(candidate.mediaHash) === null,
					);
					this.#patch(id, {
						candidates: [
							...job.candidates.slice(0, job.done),
							...noted,
							...waiting,
						],
					});
				}
				rest = noted;
			}
			const size =
				job.done >= job.total
					? RETRY_STEP
					: describe &&
						  rest
								.slice(0, TEXT_BATCH)
								.some(
									(candidate) =>
										!photoFichas.has(candidate.mediaHash),
								)
						? DESCRIBE_STEP
						: TEXT_BATCH;
			const batch = rest.slice(0, size);
			const result = await this.#lookAt(id, job.query, batch, describe);
			const current = this.#get(id);
			if (!current) return null;
			if (result.fatal) {
				this.#patch(id, {
					status: "error",
					failed: true,
					candidates: [],
				});
				toast.error(
					`Gemini rechazó la búsqueda «${current.query}». Revisá la clave en Configuración.`,
				);
				return `«${current.query}»: Gemini rechazó la búsqueda`;
			}
			const matches = [
				...new Set([...current.matches, ...result.matches]),
			];
			if (result.rateLimited) {
				// Out of quota: keep what is left for later instead of
				// counting these photos as looked at.
				this.#patch(id, {
					status: "paused",
					waitingWifi: false,
					matches,
				});
				toast.warning(
					`Gemini se quedó sin cuota en «${current.query}». Quedó en pausa: tocá Seguir más tarde.`,
				);
				return `«${current.query}»: en pausa, Gemini sin cuota`;
			}
			// Whatever nobody looked at goes back in line once; only if it
			// fails again does it count as not analysed.
			const retried = new Set(current.retried ?? []);
			const unanswered = new Set(result.unanswered);
			const again = batch.filter(
				(candidate) =>
					unanswered.has(candidate.id) && !retried.has(candidate.id),
			);
			const lost = batch.some(
				(candidate) =>
					unanswered.has(candidate.id) && retried.has(candidate.id),
			);
			for (const candidate of again) retried.add(candidate.id);
			this.#patch(id, {
				done: current.done + batch.length,
				candidates: [...current.candidates, ...again],
				retried: [...retried],
				matches,
				failed: current.failed || lost,
			});
		}
		const job = this.#get(id);
		if (!job) return null;
		this.#patch(id, { status: "done", candidates: [], retried: [] });
		const count = job.matches.length;
		const summary = `«${job.query}»: ${count} ${count === 1 ? "coincidencia" : "coincidencias"}`;
		toast.success(`Búsqueda en fotos lista · ${summary}`);
		return summary;
	}
}

export const visionQueue = new VisionQueue();
