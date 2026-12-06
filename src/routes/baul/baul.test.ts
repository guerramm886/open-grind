import { describe, expect, it } from "vitest";

import { groupByPerson, type BaulEntry } from "./baul";

const entry = (over: Partial<BaulEntry>): BaulEntry => ({
	id: Math.random().toString(36),
	fileName: "f.jpg",
	profileId: 1,
	kind: "photo",
	name: null,
	savedAt: 0,
	...over,
});

describe("groupByPerson", () => {
	it("keeps every entry, one group per profile, newest people first", () => {
		const entries = [
			entry({ profileId: 1, savedAt: 10, name: "Ana" }),
			entry({ profileId: "1", savedAt: 30 }),
			entry({ profileId: 2, savedAt: 20, kind: "video" }),
			entry({ profileId: null, savedAt: 99 }),
		];
		const people = groupByPerson(entries);
		expect(people.map((p) => p.profileId)).toEqual(["1", "2", "sin-perfil"]);
		expect(people.reduce((n, p) => n + p.items.length, 0)).toBe(4);
		expect(people[0]?.name).toBe("Ana");
		expect(people[0]?.items.map((e) => e.savedAt)).toEqual([30, 10]);
		expect(people[1]?.name).toBe("Perfil 2");
	});
});
