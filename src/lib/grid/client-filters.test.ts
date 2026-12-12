import { describe, expect, it } from "vitest";

import {
	defaultFilters,
	type GridSearchFilters,
} from "$lib/model/browse/grid/filters";
import {
	detailNeeds,
	passesDetails,
	passesTile,
	type ProfileDetails,
} from "./client-filters";
import type { RenderedGridProfile } from "./grid";

const NOW = 1_000_000;

function filters(patch: Partial<GridSearchFilters>): GridSearchFilters {
	return { ...defaultFilters, ...patch } as GridSearchFilters;
}

function tile(patch: Partial<RenderedGridProfile> = {}): RenderedGridProfile {
	return {
		type: "rendered",
		id: 1,
		displayName: "x",
		age: 30,
		distance: 100,
		profilePhotosHashes: ["a"],
		unread: null,
		onlineUntil: NOW + 1000,
		seen: null,
		isFavorite: false,
		isVisiting: false,
		isPopular: false,
		hasChattedInLast24Hrs: false,
		...patch,
	};
}

describe("passesTile", () => {
	it("lets everyone through with no filter on", () => {
		expect(passesTile(defaultFilters, tile({ age: null }), NOW)).toBe(true);
	});

	it("hides ages out of range and hidden ages", () => {
		const on = filters({ ageEnabled: true, age: [25, 35] });
		expect(passesTile(on, tile({ age: 20 }), NOW)).toBe(false);
		expect(passesTile(on, tile({ age: 40 }), NOW)).toBe(false);
		expect(passesTile(on, tile({ age: null }), NOW)).toBe(false);
		expect(passesTile(on, tile({ age: 30 }), NOW)).toBe(true);
		expect(passesTile(on, tile({ age: undefined }), NOW)).toBe(true);
	});

	it("hides people known to be offline, not unknown ones", () => {
		const on = filters({ isOnline: true });
		expect(passesTile(on, tile({ onlineUntil: NOW - 1 }), NOW)).toBe(false);
		expect(passesTile(on, tile({ onlineUntil: null }), NOW)).toBe(true);
	});

	it("hides people without photos and people chatted with today", () => {
		expect(
			passesTile(
				filters({ photosEnabled: true, photos: ["has-photos"] }),
				tile({ profilePhotosHashes: null }),
				NOW,
			),
		).toBe(false);
		expect(
			passesTile(
				filters({ haventChattedTodayEnabled: true }),
				tile({ hasChattedInLast24Hrs: true }),
				NOW,
			),
		).toBe(false);
	});
});

describe("passesDetails", () => {
	const known: ProfileDetails = {
		sexualPosition: 2,
		bodyType: 3,
		grindrTribes: [1, 4],
		height: 180,
		weight: 80000,
		relationshipStatus: 1,
		lookingFor: [2],
		meetAt: [],
		nsfw: 1,
		full: true,
	};

	it("filters by position, with 'not specified'", () => {
		const on = filters({ positionEnabled: true, positions: [1] as never });
		expect(passesDetails(on, known)).toBe(false);
		expect(passesDetails(on, { ...known, sexualPosition: 1 })).toBe(true);
		expect(passesDetails(on, { ...known, sexualPosition: null })).toBe(false);
		const withUnset = filters({
			positionEnabled: true,
			positions: [1, -1] as never,
		});
		expect(passesDetails(withUnset, { ...known, sexualPosition: null })).toBe(
			true,
		);
	});

	it("does not hide on data not read yet", () => {
		const on = filters({ bodyTypesEnabled: true, bodyTypes: [1] as never });
		expect(passesDetails(on, { sexualPosition: 2, full: false })).toBe(true);
		expect(passesDetails(on, known)).toBe(false);
	});

	it("filters by tribes and height and weight ranges", () => {
		expect(
			passesDetails(
				filters({ tribesEnabled: true, tribes: [4] as never }),
				known,
			),
		).toBe(true);
		expect(
			passesDetails(
				filters({ tribesEnabled: true, tribes: [7] as never }),
				known,
			),
		).toBe(false);
		expect(
			passesDetails(
				filters({ heightEnabled: true, height: [121, 175] }),
				known,
			),
		).toBe(false);
		expect(
			passesDetails(
				filters({ weightEnabled: true, weight: [70, 90] }),
				known,
			),
		).toBe(true);
		expect(
			passesDetails(
				filters({ weightEnabled: true, weight: [85, 90] }),
				known,
			),
		).toBe(false);
	});
});

describe("detailNeeds", () => {
	it("asks for nothing with no filter on", () => {
		expect(detailNeeds(defaultFilters)).toEqual({ short: false, full: false });
	});

	it("asks for the short profile for position, the whole one for the rest", () => {
		expect(
			detailNeeds(filters({ positionEnabled: true, positions: [1] as never })),
		).toEqual({ short: true, full: false });
		expect(
			detailNeeds(filters({ bodyTypesEnabled: true, bodyTypes: [1] as never })),
		).toEqual({ short: false, full: true });
	});
});
