// Descriptive photo search via Google's Gemini API (free tier). The user pastes
// their own API key in Settings; it's kept on this device only. Given a query
// like "moreno", Gemini looks at profile photos and says which ones match, so
// the search finds people by what's in their pictures, not just their text.

import { invoke, isTauri } from "@tauri-apps/api/core";

const KEY_STORAGE = "gemini-api-key-v1";
// "latest" alias so the app keeps working when Google rotates models (the
// pinned 2.x names already got deprecated). Lite is fast and cheap, which suits
// classifying many photos within the free tier.
const MODEL = "gemini-flash-lite-latest";
// How many photos go in one Gemini request. Small batches stay within the free
// tier's payload limits and let partial results come back sooner.
export const GEMINI_BATCH = 6;
// Thumbnails are small, so more of them fit in one request.
export const GEMINI_THUMB_BATCH = 8;

// Looking at photos needs the full Flash model: Lite answered photo searches
// badly (it missed plain things like hair colour).
const VISION_MODEL = "gemini-flash-latest";

export function geminiEndpoint(key: string, model = MODEL): string {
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

function parseMatchNumbers(text: string): number[] {
	const bracket = text.match(/\[[\s\S]*?\]/);
	const body = bracket ? bracket[0] : text;
	return [...body.matchAll(/\d+/g)]
		.map((match) => Number(match[0]))
		.filter((value) => Number.isFinite(value));
}

/** Photo numbers marked as matching, from the JSON answer (or, if the model
 *  answered something else, any numbers in a list). */
export function matchedNumbers(text: string): number[] {
	try {
		const value: unknown = JSON.parse(text);
		if (Array.isArray(value) && value.every((item) => typeof item === "number"))
			return value as number[];
		if (Array.isArray(value))
			return value
				.filter(
					(item): item is { foto: number; coincide: boolean } =>
						typeof item === "object" &&
						item !== null &&
						typeof (item as { foto?: unknown }).foto === "number" &&
						(item as { coincide?: unknown }).coincide === true,
				)
				.map((item) => item.foto);
	} catch {
		/* not JSON: fall back below */
	}
	return parseMatchNumbers(text);
}

export type VisionCandidate ={ id: number; mediaHash: string };

export type BatchResult = {
	/** Ids from the batch whose photo matches the query. */
	matches: number[];
	/** Some photo couldn't be fetched or the request failed. */
	failed: boolean;
	/** The key was rejected: no point in sending more batches. */
	fatal: boolean;
};

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ask Gemini which photos of one batch (up to GEMINI_BATCH) match `query`.
 * Waits and retries when the free tier's rate limit is hit; `shouldStop` lets
 * the caller abandon that wait.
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
	const result: BatchResult = { matches: [], failed: false, fatal: false };
	if (!gemini.configured) return { ...result, failed: true, fatal: true };
	const order: number[] = [];
	const images: unknown[] = [];
	for (const candidate of batch) {
		if (shouldStop?.()) return result;
		const data = await photoBase64(candidate.mediaHash, thumbs);
		if (!data) {
			result.failed = true;
			continue;
		}
		// Each photo goes right after its own label, so the numbers in the
		// answer can't get mixed up.
		images.push(
			{ text: `Foto ${order.length + 1}:` },
			{ inlineData: { mimeType: "image/jpeg", data } },
		);
		order.push(candidate.id);
	}
	if (order.length === 0) return result;
	const parts: unknown[] = [
		{
			text:
				`Sos un buscador de fotos literal. Te paso ${order.length} fotos de perfil, cada una después de su número ("Foto N:"). ` +
				`Para CADA foto decidí si lo que se ve cumple, tal cual, esta búsqueda: "${query}". ` +
				`Mirá rasgos visibles: color y largo del pelo, tono de piel, barba, vello, tatuajes, contextura, edad aparente, ropa, lugar y objetos. ` +
				`Interpretá la búsqueda como la diría una persona común (por ejemplo "rubio" = pelo rubio o claro; "morocho" = pelo oscuro). ` +
				`Si la foto no muestra a una persona o no se puede saber, poné false. ` +
				`Contestá una entrada por foto, con su número.`,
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
						foto: { type: "INTEGER" },
						coincide: { type: "BOOLEAN" },
					},
					required: ["foto", "coincide"],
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
	for (let attempt = 0; attempt < 4; attempt += 1) {
		if (shouldStop?.()) return result;
		try {
			const response = await fetch(geminiEndpoint(gemini.apiKey, VISION_MODEL), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body,
			});
			if (response.status === 429 || response.status === 503) {
				// Rate limited / overloaded: the free tier recovers within a
				// minute, so wait instead of losing the batch.
				await sleep(20000);
				continue;
			}
			if (!response.ok) {
				console.error("[gemini] HTTP", response.status);
				result.failed = true;
				result.fatal = [400, 401, 403].includes(response.status);
				return result;
			}
			const json: unknown = await response.json();
			const text =
				(
					json as {
						candidates?: {
							content?: { parts?: { text?: string }[] };
						}[];
					}
				)?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
			const blocked = (
				json as { promptFeedback?: { blockReason?: string } }
			)?.promptFeedback?.blockReason;
			if (blocked || text === "") {
				console.warn("[gemini] no answer for this batch", blocked ?? "");
				result.failed = true;
				return result;
			}
			for (const number of matchedNumbers(text)) {
				const id = order[number - 1];
				if (id !== undefined && !result.matches.includes(id))
					result.matches.push(id);
			}
			return result;
		} catch (error) {
			console.error("[gemini] request failed", error);
			// Likely offline for a moment (e.g. the phone switching networks).
			await sleep(5000);
		}
	}
	result.failed = true;
	return result;
}
