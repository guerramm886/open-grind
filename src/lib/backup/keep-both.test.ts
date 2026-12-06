import { describe, expect, it } from "vitest";

import { keepBoth, mergeCrossed, mergeShared } from "./shared-settings.svelte";

describe("keepBoth", () => {
	it("joins notes of both sides, the phone's first for the same profile", () => {
		const value = keepBoth(
			"profile-notes-v1",
			JSON.stringify({ 1: "mío", 2: "solo acá" }),
			JSON.stringify({ 1: "backup", 3: "solo en el backup" }),
		);
		expect(JSON.parse(value ?? "")).toEqual({
			1: "mío",
			2: "solo acá",
			3: "solo en el backup",
		});
	});

	it("joins sets by id without repeating them", () => {
		const value = keepBoth(
			"media-sets-v1",
			JSON.stringify([{ id: "a", name: "A" }]),
			JSON.stringify([
				{ id: "a", name: "viejo" },
				{ id: "b", name: "B" },
			]),
		);
		expect(JSON.parse(value ?? "")).toEqual([
			{ id: "a", name: "A" },
			{ id: "b", name: "B" },
		]);
	});

	it("takes the other copy when the phone has nothing", () => {
		expect(keepBoth("anything", null, "x")).toBe("x");
		expect(keepBoth("anything", "mine", "x")).toBe("mine");
	});

	it("never loses a cross from either side", () => {
		const merged = mergeCrossed(
			{ crossed: JSON.stringify({ 1: 10 }), undone: null },
			{ crossed: JSON.stringify({ 2: 20 }), undone: null },
		);
		expect(
			Object.keys(JSON.parse(merged.crossed) as Record<string, number>),
		).toEqual(["1", "2"]);
	});

	it("brings notes from the server to a new phone of the same account", () => {
		const result = mergeShared(
			"phone",
			{},
			{ "profile-notes-v1": JSON.stringify({ 5: "nota" }) },
		);
		expect(result.local["profile-notes-v1"]).toBe(JSON.stringify({ 5: "nota" }));
	});
});
