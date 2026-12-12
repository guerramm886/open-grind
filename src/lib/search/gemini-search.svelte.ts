// Descriptive photo search via Google's Gemini API (free tier). The user pastes
// their own API key in Settings; it's kept on this device only.
//
// Gemini looks at each profile's photos ONCE and writes down what the person
// looks like (see photo-fichas). A search then only reads those notes (text,
// many profiles per request), so it is fast and cheap; photos are only looked
// at again for profiles that have no note yet.

import { invoke, isTauri } from "@tauri-apps/api/core";

const KEY_STORAGE = "gemini-api-key-v1";
// "latest" alias so the app keeps working when Google rotates models.
export const VISION_MODEL = "gemini-flash-lite-latest";
// Tried in this order. Each model has its own free quota, and Google often
// answers 503 ("high demand") for one while the others work. The newest full
// Flash models only give 20 requests a day for free, so they are not here.
const MODELS = [
	"gemini-3.6-flash",
	"gemini-flash-lite-latest",
	"gemini-3.1-flash-lite",
];
/** Profiles described per request (looking at photos). */
export const DESCRIBE_BATCH = 12;
/** Notes read per request when searching (text only). */
export const TEXT_BATCH = 150;
// Photos looked at per profile (when the grid knows more than the first one).
const PHOTOS_PER_PROFILE = 2;

const restingUntil = new Map<string, number>();

/** How long a model that refused is left alone. */
function restFor(status: number, body: string): number {
	if (status === 404) return 24 * 60 * 60_000; // gone
	if (status === 429)
		return body.includes("PerDay") ? 3 * 60 * 60_000 : 60_000;
	return 20_000; // 503: overloaded for a moment
}

function awakeModels(): string[] {
	const now = Date.now();
	return MODELS.filter((model) => (restingUntil.get(model) ?? 0) <= now);
}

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
async function photoBase64(mediaHash: string): Promise<string | null> {
	// The grid's own size: light, and enough to tell hair, skin, body, place.
	const url = `https://cdns.grindr.com/images/thumb/320x320/${mediaHash}`;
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

/** The notes written for each numbered profile; null if it can't be read. */
export function readDescriptions(text: string): Map<number, string> | null {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(value)) return null;
	const found = new Map<number, string>();
	for (const item of value) {
		if (typeof item !== "object" || item === null) continue;
		const entry = item as { perfil?: unknown; descripcion?: unknown };
		if (
			typeof entry.perfil === "number" &&
			typeof entry.descripcion === "string" &&
			entry.descripcion.trim() !== ""
		)
			found.set(entry.perfil, entry.descripcion.trim());
	}
	return found;
}

export type VisionCandidate = {
	id: number;
	mediaHash: string;
	/** More photos of the same profile, when the grid knows them. */
	more?: string[];
};

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

type Reply = {
	/** The answer's text; null when there was none. */
	text: string | null;
	/** The key was rejected: no point in sending more. */
	fatal: boolean;
	/** Every model kept refusing for quota: better to pause. */
	rateLimited: boolean;
};

/**
 * One request to Gemini, trying the next model when one is overloaded or out
 * of quota, and waiting a little when all are. `shouldStop` abandons the wait.
 */
async function generate({
	parts,
	schema,
	shouldStop,
}: {
	parts: unknown[];
	schema: unknown;
	shouldStop?: () => boolean;
}): Promise<Reply> {
	const body = JSON.stringify({
		contents: [{ parts }],
		generationConfig: {
			temperature: 0,
			responseMimeType: "application/json",
			responseSchema: schema,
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
		if (shouldStop?.()) return { text: null, fatal: false, rateLimited: false };
		try {
			let response: Response | null = null;
			let refused = true;
			for (const model of awakeModels()) {
				response = await fetch(geminiEndpoint(gemini.apiKey, model), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body,
				});
				refused = [429, 503, 404].includes(response.status);
				if (!refused) break;
				const why = await response.text().catch(() => "");
				console.warn("[gemini]", model, "HTTP", response.status);
				restingUntil.set(
					model,
					Date.now() + restFor(response.status, why),
				);
				if (shouldStop?.())
					return { text: null, fatal: false, rateLimited: false };
			}
			if (response === null || refused) {
				// Every model refused. If some only need a moment, wait for
				// it; if all are out for hours, there is nothing to wait for.
				limited = true;
				const soonest = Math.min(
					...MODELS.map((model) => restingUntil.get(model) ?? 0),
				);
				const wait = soonest - Date.now();
				if (wait > 90_000) break;
				await sleep(Math.max(5000, wait + 500));
				continue;
			}
			limited = false;
			if (!response.ok) {
				console.error("[gemini] HTTP", response.status);
				return {
					text: null,
					fatal: [400, 401, 403].includes(response.status),
					rateLimited: false,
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
			if (blocked || text === "") {
				console.warn("[gemini] no answer", blocked ?? "");
				return { text: null, fatal: false, rateLimited: false };
			}
			return { text, fatal: false, rateLimited: false };
		} catch (error) {
			console.error("[gemini] request failed", error);
			// Likely offline for a moment (e.g. the phone switching networks).
			await sleep(5000);
		}
	}
	return { text: null, fatal: false, rateLimited: limited };
}

export type DescribeResult = {
	/** The note written for each profile id. */
	descriptions: Map<number, string>;
	/** Ids nobody could describe (photo not fetched, no answer). */
	unanswered: number[];
	fatal: boolean;
	rateLimited: boolean;
};

/**
 * Look at the photos of a few profiles and write down, for each, what the
 * person looks like. Done once per profile; searches read these notes.
 */
export async function geminiDescribeBatch({
	batch,
	shouldStop,
}: {
	batch: VisionCandidate[];
	shouldStop?: () => boolean;
}): Promise<DescribeResult> {
	const result: DescribeResult = {
		descriptions: new Map(),
		unanswered: [],
		fatal: false,
		rateLimited: false,
	};
	const everyone = batch.map((candidate) => candidate.id);
	if (!gemini.configured)
		return { ...result, unanswered: everyone, fatal: true };
	const order: number[] = [];
	const images: unknown[] = [];
	// Photos are fetched a few at a time, not one after another.
	const fetched = await Promise.all(
		batch.map(async (candidate) => {
			const hashes = [
				...new Set([candidate.mediaHash, ...(candidate.more ?? [])]),
			].slice(0, PHOTOS_PER_PROFILE);
			const photos = await Promise.all(
				hashes.map((hash) => photoBase64(hash)),
			);
			return photos.filter((data): data is string => data !== null);
		}),
	);
	if (shouldStop?.()) return { ...result, unanswered: everyone };
	batch.forEach((candidate, index) => {
		const photos = fetched[index] ?? [];
		if (photos.length === 0) {
			result.unanswered.push(candidate.id);
			return;
		}
		// Each profile's photos go right after its own label, so the numbers
		// in the answer can't get mixed up.
		images.push({ text: `Perfil ${order.length + 1}:` });
		for (const data of photos)
			images.push({ inlineData: { mimeType: imageMimeType(data), data } });
		order.push(candidate.id);
	});
	if (order.length === 0) return result;
	const reply = await generate({
		parts: [
			{
				text:
					`Te paso fotos de ${order.length} perfiles; las de cada uno vienen después de su número ("Perfil N:") y pueden ser una o dos de la misma persona. ` +
					`Para CADA perfil escribí una ficha en español, en una sola línea de hasta 45 palabras, con lo que se VE: ` +
					`pelo (decí SIEMPRE el color real, eligiendo entre: rubio, castaño claro, castaño oscuro, negro, pelirrojo, teñido de otro color; aparte decí si tiene canas: "con canas", "canoso" o "sin canas"; el largo; o rapado/calvo), ` +
					`piel (blanca, trigueña, morena, negra, o amarilla si tiene rasgos orientales/asiáticos: en ese caso escribí "piel amarilla, rasgos orientales"), ` +
					`contextura (delgado, atlético, musculoso, promedio, robusto, gordo), edad aparente (por ejemplo "unos 25"), ` +
					`tatuajes, piercings, anteojos, gorra, ropa, qué se ve (cara, torso desnudo, cuerpo entero, cola, desnudo), rasgos llamativos, lugar y objetos. ` +
					`No inventes: lo que no se ve, decilo ("no se ve la cara", "pelo no visible"). Si no hay una persona, decí qué hay ("dibujo", "paisaje", "texto"). ` +
					`Una entrada por perfil, con su número.`,
			},
			...images,
		],
		schema: {
			type: "ARRAY",
			items: {
				type: "OBJECT",
				properties: {
					perfil: { type: "INTEGER" },
					descripcion: { type: "STRING" },
				},
				required: ["perfil", "descripcion"],
				propertyOrdering: ["perfil", "descripcion"],
			},
		},
		shouldStop,
	});
	const found = reply.text === null ? null : readDescriptions(reply.text);
	order.forEach((id, index) => {
		const text = found?.get(index + 1);
		if (text) result.descriptions.set(id, text);
		else result.unanswered.push(id);
	});
	return { ...result, fatal: reply.fatal, rateLimited: reply.rateLimited };
}

export type PickResult = {
	/** Ids whose note fits the search. */
	matches: number[];
	/** The request got an answer (else nobody here was checked). */
	answered: boolean;
	fatal: boolean;
	rateLimited: boolean;
};

/** Which of these notes fit the search. Text only: many per request. */
export async function geminiPickFromNotes({
	query,
	notes,
	shouldStop,
}: {
	query: string;
	notes: { id: number; text: string }[];
	shouldStop?: () => boolean;
}): Promise<PickResult> {
	if (notes.length === 0)
		return { matches: [], answered: true, fatal: false, rateLimited: false };
	if (!gemini.configured)
		return { matches: [], answered: false, fatal: true, rateLimited: false };
	const list = notes
		.map((note, index) => `${index + 1}. ${note.text.replace(/\s+/g, " ")}`)
		.join("\n");
	const reply = await generate({
		parts: [
			{
				text:
					`Abajo hay fichas numeradas: cada una describe lo que se ve en las fotos de un perfil. ` +
					`Búsqueda: "${query}". ` +
					`Devolvé los números de las fichas de las personas que cumplen la búsqueda, entendida como la diría alguien en Argentina hablando del aspecto de una persona: ` +
					`"rubio" = pelo rubio (también rubio oscuro o teñido de rubio); "negro" = persona de piel negra (NO el color del pelo ni de la ropa); ` +
					`"morocho" = pelo oscuro o piel morena; "castaño" = castaño claro u oscuro; "canoso" o "canas" = con canas; "oriental", "asiático" o "chino" = piel amarilla o rasgos orientales; "baby face" = cara aniñada; ` +
					`"colorado" = pelirrojo; "pelado" = calvo o rapado; "oso" = robusto y velludo; "twink" = joven, delgado y lampiño. ` +
					`Incluí solo las fichas que lo dicen o lo dejan claro. Si la ficha no menciona ese rasgo o dice que no se ve, NO la incluyas. ` +
					`Contestá solo la lista de números (vacía si ninguna cumple).\n\n` +
					list,
			},
		],
		schema: { type: "ARRAY", items: { type: "INTEGER" } },
		shouldStop,
	});
	const answer = reply.text === null ? null : readAnswer(reply.text);
	const matches: number[] = [];
	for (const number of answer?.matches ?? []) {
		const id = notes[number - 1]?.id;
		if (id !== undefined && !matches.includes(id)) matches.push(id);
	}
	return {
		matches,
		answered: answer !== null,
		fatal: reply.fatal,
		rateLimited: reply.rateLimited,
	};
}
