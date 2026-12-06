import { describe, expect, it } from "vitest";

import { normalizeText } from "./message-search.svelte";

describe("normalizeText", () => {
	it("ignores upper case and accents", () => {
		expect(normalizeText("HOLA Cómo ESTÁS")).toBe("hola como estas");
		expect(normalizeText("hola como estas")).toBe(normalizeText("HOLA CÓMO ESTÁS"));
	});

	it("keeps ñ findable from n", () => {
		expect(normalizeText("MAÑANA")).toBe("manana");
	});
});
