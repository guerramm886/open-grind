import { describe, expect, it } from "vitest";

import { mergeCrossed, mergeShared } from "./shared-settings.svelte";

const PHRASES = "greeting-phrases-v1";
const MESSAGE = "greeting-message-v1";
const CROSSED = "crossed-profiles-v1";
const UNDONE = "crossed-profiles-undone-v1";
const list = (...items: string[]) => JSON.stringify(items);

describe("crossed people", () => {
	it("keeps the crosses of both sides", () => {
		const merged = mergeCrossed(
			{ crossed: JSON.stringify({ 1: true, 2: 100 }), undone: null },
			{ crossed: JSON.stringify({ 3: 50 }), undone: null },
		);
		const crossed = JSON.parse(merged.crossed) as Record<string, unknown>;
		expect(Object.keys(crossed).sort()).toEqual(["1", "2", "3"]);
	});

	it("an un-cross after the cross wins, a cross after the un-cross wins", () => {
		const merged = mergeCrossed(
			{ crossed: JSON.stringify({ 1: true, 2: 300 }), undone: null },
			{ crossed: null, undone: JSON.stringify({ 1: 200, 2: 200 }) },
		);
		expect(JSON.parse(merged.crossed)).toEqual({ 2: 300 });
		expect(JSON.parse(merged.undone)).toEqual({ 1: 200, 2: 200 });
	});
});

describe("shared settings", () => {
	it("first merge joins the phrase lists of both sides", () => {
		const result = mergeShared(
			"phone",
			{ [PHRASES]: list("hola", "foto?") },
			{ [PHRASES]: list("hola", "edad?") },
			1000,
		);
		expect(result.local[PHRASES]).toBe(list("hola", "foto?", "edad?"));
		expect(result.remote[PHRASES]).toBe(list("hola", "foto?", "edad?"));
	});

	it("a phrase deleted on one side is deleted on the other", () => {
		const base = JSON.stringify({ [PHRASES]: list("a", "b") });
		const result = mergeShared(
			"phone",
			{ [PHRASES]: list("a", "b"), "shared-sync-base-phone-v1": base },
			{ [PHRASES]: list("a") },
			1000,
		);
		expect(result.local[PHRASES]).toBe(list("a"));
		expect(result.remote[PHRASES]).toBeUndefined();
	});

	it("the greeting changed last wins when both changed", () => {
		const base = JSON.stringify({ [MESSAGE]: "viejo" });
		const result = mergeShared(
			"web",
			{ [MESSAGE]: "web", "shared-sync-base-web-v1": base },
			{
				[MESSAGE]: "celular",
				"shared-sync-stamps-phone-v1": JSON.stringify({
					[MESSAGE]: 2000,
				}),
			},
			1000,
		);
		expect(result.local[MESSAGE]).toBe("celular");
	});

	it("crosses travel both ways and nothing changes when equal", () => {
		const result = mergeShared(
			"phone",
			{ [CROSSED]: JSON.stringify({ 1: 10 }) },
			{ [CROSSED]: JSON.stringify({ 2: 20 }) },
			1000,
		);
		const merged = JSON.stringify({ 1: 10, 2: 20 });
		expect(result.local[CROSSED]).toBe(merged);
		expect(result.remote[CROSSED]).toBe(merged);
		expect(result.remote[UNDONE]).toBe("{}");

		const again = mergeShared(
			"phone",
			{
				[CROSSED]: merged,
				[UNDONE]: "{}",
				"shared-sync-base-phone-v1": result.base,
				"shared-sync-stamps-phone-v1": result.stamps,
			},
			{
				[CROSSED]: merged,
				[UNDONE]: "{}",
				"shared-sync-stamps-phone-v1": result.stamps,
			},
			2000,
		);
		expect(again.local).toEqual({});
		expect(again.remote).toEqual({});
	});
});
