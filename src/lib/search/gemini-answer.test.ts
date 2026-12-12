import { describe, expect, it } from "vitest";

import {
	imageMimeType,
	matchedNumbers,
	readAnswer,
} from "./gemini-search.svelte";

describe("matchedNumbers", () => {
	it("keeps only the photos marked as matching", () => {
		const text = JSON.stringify([
			{ foto: 1, coincide: false },
			{ foto: 2, coincide: true },
			{ foto: 3, coincide: true },
		]);
		expect(matchedNumbers(text)).toEqual([2, 3]);
	});

	it("still reads a plain list of numbers", () => {
		expect(matchedNumbers("[1, 4]")).toEqual([1, 4]);
	});

	it("matches nobody when the answer was cut short", () => {
		const cut =
			'[{"perfil":1,"visto":"pelo oscuro","coincide":false},{"perfil":2';
		expect(matchedNumbers(cut)).toEqual([]);
		expect(readAnswer(cut)).toBeNull();
	});
});

describe("readAnswer", () => {
	it("tells which profiles got an answer", () => {
		const text = JSON.stringify([
			{ perfil: 1, visto: "pelo rubio", coincide: true },
			{ perfil: 3, visto: "pelo negro", coincide: false },
		]);
		expect(readAnswer(text)).toEqual({ matches: [1], answered: [1, 3] });
	});

	it("takes a plain list as an answer about everyone", () => {
		expect(readAnswer("[2]")).toEqual({ matches: [2], answered: null });
	});
});

describe("imageMimeType", () => {
	it("recognises what the bytes are", () => {
		expect(imageMimeType("/9j/4AAQ")).toBe("image/jpeg");
		expect(imageMimeType("UklGRiQAAABXRUJQ")).toBe("image/webp");
		expect(imageMimeType("iVBORw0KGgo")).toBe("image/png");
	});
});
