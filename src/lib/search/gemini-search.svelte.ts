// Descriptive photo search via Google's Gemini API (free tier). The user pastes
// their own API key in Settings; it's kept on this device only. Given a query
// like "moreno", Gemini looks at profile photos and says which ones match, so
// the search finds people by what's in their pictures, not just their text.

import { invoke, isTauri } from "@tauri-apps/api/core";

const KEY_STORAGE = "gemini-api-key-v1";
// Looking at photos (and at the screen, in the bubble) needs the full Flash
// model: Lite answered badly (it missed plain things like hair colour).
// "latest" alias so the app keeps working when Google rotates models (the
// pinned 2.x names already got deprecated).
export const VISION_MODEL = "gemini-flash-latest";
// Google often answers 503 ("high demand") or 429 for one model while the
// others work: instead of waiting on the first, try the next one.
const VISION_FALLBACKS = [
	VISION_MODEL,
	"gemini-2.5-flash",
	"gemini-flash-lite-latest",
];
// A model that just refused is skipped for a while.
const MODEL_REST_MS = 3 * 60_000;
const restingUntil = new Map<string, number>();

function availableModels(): string[] {
	const now = Date.now();
	const awake = VISION_FALLBACKS.filter(
		(model) => (restingUntil.get(model) ?? 0) <= now,
	);
	// Everyone resting: start over from the best one.
	return awake.length > 0 ? awake : [...VISION_FALLBACKS];
}
// How many profiles go in one Gemini request. Small batches stay within the
// free tier's payload limits and let partial results come back sooner.
export const GEMINI_BATCH = 6;
// Thumbnails are small, so more of them fit in one request.
export const GEMINI_THUMB_BATCH = 8;
// Photos looked at per profile (when the grid knows more than the first one).
const PHOTOS_PER_PROFILE = 3;
const THUMBS_PER_PROFILE = 2;

export function geminiEndpoint(key: string, model = VISION_MODEL): string {
	return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
}

class GeminiSettings {
	apiKey = $state(load());

	get configured(): boolean {
		return this.apiKey.trim() !== "";
	}

	save(key: string): void {
		this.apiKey = key.trim();
		try {
			if (this.apiKey) localStorage.setItem(KEY_STORAGE, this.apiKey);
			else localStorage.removeItem(KEY_STORAGE);
		} catch {
			/* storage unavailable */
		}
	}
}

function load(): string {
	try {
		return localStorage.getItem(KEY_STORAGE) ?? "";
	} catch {
		return "";
	}
}

export const gemini = new GeminiSettings();

// Fetch a profile photo and return it base64-encoded. On Tauri the webview can't
// fetch Grindr media directly (mixed content), so the native command does it.
async function photoBase64(
	mediaHash: string,
	thumb = false,
): Promise<string | null> {
	// The thumbnail is what the grid shows: much lighter, enough for an overview.
	const url = thumb
		? `https://cdns.grindr.com/images/thumb/320x320/${mediaHash}`
		: `https://cdns.grindr.com/images/profile/1024x1024/${mediaHash}`;
	try {
		if (isTauri()) {
			return await invoke<string>("fetch_media_b64", {
				url,
				isVideo: false,
			});
		}
		const response = await fetch(url);
		if (!response.ok) return null;
		const buffer = await response.arrayBuffer();
		const bytes = new Uint8Array(buffer);
		let binary = "";
		for (let i = 0; i < bytes.length; i += 1)
			binary += String.fromCharCode(bytes[i] ?? 0);
		return btoa(binary);
	} catch {
		return null;
	}
}

/** What kind of image these base64 bytes are (the CDN doesn't always send JPEG). */
export function imageMimeType(base64: string): string {
	if (base64.startsWith("iVBOR")) return "image/png";
	if (base64.startsWith("UklGR")) return "image/webp";
	if (base64.startsWith("R0lG")) return "image/gif";
	return "image/jpeg";
}

export type GeminiAnswer = {
	/** Numbers marked as matching. */
	matches: number[];
	/** Numbers the answer says something about; null = it didn't say (a plain
	 *  list of matches), so every number counts as answered. */
	answered: number[] | null;
};

/**
 * Read Gemini's answer. Null when it isn't valid JSON (cut short, or something
 * else entirely): the batch then counts as not looked at, never as "all match".
 */
export function readAnswer(text: string): GeminiAnswer | null {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(value)) return null;
	if (value.every((item) => typeof item === "number"))
		return { matches: value, answered: null };
	const matches: number[] = [];
	const answered: number[] = [];
	for (const item of value) {
		if (typeof item !== "object" || item === null) continue;
		const entry = item as {
			perfil?: unknown;
			foto?: unknown;
			coincide?: unknown;
		};
		const number =
			typeof entry.perfil === "number"
				? entry.perfil
				: typeof entry.foto === "number"
					? entry.foto
					: null;
		if (number === null || typeof entry.coincide !== "boolean") continue;
		answered.push(number);
		if (entry.coincide) matches.push(number);
	}
	return { matches, answered };
}

/** Numbers marked as matching in the answer; none if it can't be read. */
export function matchedNumbers(text: string): number[] {
	return readAnswer(text)?.matches ?? [];
}

export type VisionCandidate = {
	id: number;
	mediaHash: string;
	/** More photos of the same profile, when the grid knows them. */
	more?: string[];
};

export type BatchResult = {
	/** Ids from the batch whose photos match the query. */
	matches: number[];
	/** Ids from the batch nobody looked at (photo not fetched, no answer). */
	unanswered: number[];
	/** Some photo couldn't be fetched or the request failed. */
	failed: boolean;
	/** The key was rejected: no point in sending more batches. */
	fatal: boolean;
	/** Gemini kept refusing for quota: better to pause than to skip photos. */
	rateLimited: boolean;
};

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ask Gemini which profiles of one batch (up to GEMINI_BATCH) match `query`.
 * Waits and retries when the free tier's rate limit is hit; `shouldStop` lets
 * the caller abandon that wait. Whatever it could not look at comes back in
 * `unanswered`, so the caller can try those again instead of losing them.
 */
export async function geminiMatchBatch({
	query,
	batch,
	thumbs = false,
	shouldStop,
}: {
	query: string;
	batch: VisionCandidate[];
	/** Look at the grid thumbnails instead of the full-size photo. */
	thumbs?: boolean;
	shouldStop?: () => boolean;
}): Promise<BatchResult> {
	const result: BatchResult = {
		matches: [],
		unanswered: [],
		failed: false,
		fatal: false,
		rateLimited: false,
	};
	const everyone = batch.map((candidate) => candidate.id);
	if (!gemini.configured)
		return { ...result, unanswered: everyone, failed: true, fatal: true };
	const order: number[] = [];
	const images: unknown[] = [];
	const perProfile = thumbs ? THUMBS_PER_PROFILE : PHOTOS_PER_PROFILE;
	for (const candidate of batch) {
		if (shouldStop?.()) return { ...result, unanswered: everyone };
		const hashes = [
			...new Set([candidate.mediaHash, ...(candidate.more ?? [])]),
		].slice(0, perProfile);
		const photos: string[] = [];
		for (const hash of hashes) {
			const data = await photoBase64(hash, thumbs);
			if (data) photos.push(data);
		}
		if (photos.length === 0) {
			result.failed = true;
			result.unanswered.push(candidate.id);
			continue;
		}
		// Each profile's photos go right after its own label, so the numbers
		// in the answer can't get mixed up.
		images.push({ text: `Perfil ${order.length + 1}:` });
		for (const data of photos)
			images.push({
				inlineData: { mimeType: imageMimeType(data), data },
			});
		order.push(candidate.id);
	}
	if (order.length === 0) return result;
	const unansweredAll = (): BatchResult => ({
		...result,
		failed: true,
		unanswered: [...result.unanswered, ...order],
	});
	const parts: unknown[] = [
		{
			text:
				`Sos un buscador de fotos. Te paso fotos de ${order.length} perfiles; las de cada uno vienen después de su número ("Perfil N:") y pueden ser una o varias de la misma persona. ` +
				`Búsqueda: "${query}". ` +
				`Para CADA perfil, primero anotá en "visto" lo que se ve de esa persona que tenga que ver con la búsqueda (por ejemplo el color real del pelo, la barba, la piel, el cuerpo, la ropa), y después decidí "coincide". ` +
				`Mirá rasgos visibles: color y largo del pelo, tono de piel, barba, vello, tatuajes, contextura, edad aparente, ropa, lugar y objetos. ` +
				`Interpretá la búsqueda como la diría una persona común (por ejemplo "rubio" = pelo rubio, rubio oscuro, dorado o claro, aunque la luz sea mala; "morocho" = pelo oscuro). ` +
				`"coincide" es true si en alguna de sus fotos se ve que cumple; si cumple a medias o con poca luz pero es lo más probable, también true. ` +
				`Si ninguna foto muestra a la persona o directamente no se puede ver el rasgo, false. ` +
				`Contestá una entrada por perfil, con su número.`,
		},
		...images,
	];
	const body = JSON.stringify({
		contents: [{ parts }],
		generationConfig: {
			temperature: 0,
			responseMimeType: "application/json",
			responseSchema: {
				type: "ARRAY",
				items: {
					type: "OBJECT",
					properties: {
						perfil: { type: "INTEGER" },
						visto: { type: "STRING" },
						coincide: { type: "BOOLEAN" },
					},
					required: ["perfil", "visto", "coincide"],
					propertyOrdering: ["perfil", "visto", "coincide"],
				},
			},
		},
		// Profile photos often show skin: without this many batches come back
		// empty (blocked) and look like "nobody matched".
		safetySettings: [
			"HARM_CATEGORY_HARASSMENT",
			"HARM_CATEGORY_HATE_SPEECH",
			"HARM_CATEGORY_SEXUALLY_EXPLICIT",
			"HARM_CATEGORY_DANGEROUS_CONTENT",
		].map((category) => ({ category, threshold: "BLOCK_NONE" })),
	});
	let limited = false;
	for (let attempt = 0; attempt < 4; attempt += 1) {
		if (shouldStop?.()) return unansweredAll();
		try {
			let response: Response | null = null;
			for (const model of availableModels()) {
				response = await fetch(geminiEndpoint(gemini.apiKey, model), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				});
				if (
					response.status !== 429 &&
					response.status !== 503 &&
					response.status !== 404
				)
					break;
				// Overloaded, out of quota or gone: let it rest, try the next.
				console.warn("[gemini]", model, "HTTP", response.status);
				restingUntil.set(model, Date.now() + MODEL_REST_MS);
				if (shouldStop?.()) return unansweredAll();
			}
			if (
				response === null ||
				response.status === 429 ||
				response.status === 503 ||
				response.status === 404
			) {
				// Every model refused: the free tier recovers within a
				// minute, so wait instead of losing the batch.
				limited = true;
				await sleep(15000);
				continue;
			}
			limited = false;
			if (!response.ok) {
				console.error("[gemini] HTTP", response.status);
				return {
					...unansweredAll(),
					fatal: [400, 401, 403].includes(response.status),
				};
			}
			const json: unknown = await response.json();
			const text = (
				(
					json as {
						candidates?: {
							content?: { parts?: { text?: string }[] };
						}[];
					}
				)?.candidates?.[0]?.content?.parts ?? []
			)
				.map((part) => (typeof part.text === "string" ? part.text : ""))
				.join("");
			const blocked = (
				json as { promptFeedback?: { blockReason?: string } }
			)?.promptFeedback?.blockReason;
			const answer = blocked || text === "" ? null : readAnswer(text);
			if (!answer) {
				console.warn(
					"[gemini] no answer for this batch",
					blocked ?? "",
				);
				return unansweredAll();
			}
			for (const number of answer.matches) {
				const id = order[number - 1];
				if (id !== undefined && !result.matches.includes(id))
					result.matches.push(id);
			}
			if (answer.answered) {
				const answered = new Set(answer.answered);
				order.forEach((id, index) => {
					if (!answered.has(index + 1)) result.unanswered.push(id);
				});
			}
			if (result.unanswered.length > 0) result.failed = true;
			return result;
		} catch (error) {
			console.error("[gemini] request failed", error);
			// Likely offline for a moment (e.g. the phone switching networks).
			await sleep(5000);
		}
	}
	return { ...unansweredAll(), rateLimited: limited };
}
