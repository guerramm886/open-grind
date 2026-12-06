import { describe, expect, it } from "vitest";

import { matchedNumbers } from "./gemini-search.svelte";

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
});
