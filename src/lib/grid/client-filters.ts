// The search filters, checked here on each profile too. Grindr's server is
// supposed to apply them, but it skips the ones the account doesn't pay for
// (and some it just ignores), so without this they "don't filter".

import {
	AGE_MAX,
	AGE_MIN,
	type GridSearchFilters,
	HEIGHT_CM_MAX,
	HEIGHT_CM_MIN,
	isFullRange,
	WEIGHT_KG_MAX,
	WEIGHT_KG_MIN,
} from "$lib/model/browse/grid/filters";
import type { RenderedGridProfile } from "./grid";

/** "Prefiero no decir" in every list filter. */
const NOT_SPECIFIED = -1;

/**
 * What the grid tile doesn't carry, read from the profile. A field left out
 * (undefined) is not known yet: it doesn't hide anyone.
 */
export type ProfileDetails = {
	age?: number | null;
	sexualPosition?: number | null;
	bodyType?: number | null;
	grindrTribes?: number[];
	height?: number | null;
	weight?: number | null;
	relationshipStatus?: number | null;
	lookingFor?: number[];
	meetAt?: number[];
	nsfw?: number | null;
	/** Read from the whole profile (not just the short one). */
	full: boolean;
};

function listOn(enabled: boolean, values: readonly number[]): boolean {
	return enabled && values.length > 0;
}

function rangeOn(
	enabled: boolean,
	range: readonly number[],
	min: number,
	max: number,
): boolean {
	return enabled && !isFullRange({ range: [...range], min, max });
}

/** Which profile data the filters that are on need. */
export function detailNeeds(filters: GridSearchFilters): {
	/** Position (comes with the short profile, many at once). */
	short: boolean;
	/** Body, height, weight, tribes… (one whole profile each). */
	full: boolean;
} {
	return {
		short: listOn(filters.positionEnabled, filters.positions),
		full:
			listOn(filters.bodyTypesEnabled, filters.bodyTypes) ||
			listOn(filters.tribesEnabled, filters.tribes) ||
			listOn(
				filters.relationshipStatusesEnabled,
				filters.relationshipStatuses,
			) ||
			listOn(filters.acceptNSFWPicsEnabled, filters.acceptNSFWPics) ||
			listOn(filters.lookingForEnabled, filters.lookingFor) ||
			listOn(filters.meetAtEnabled, filters.meetAt) ||
			rangeOn(
				filters.heightEnabled,
				filters.height,
				HEIGHT_CM_MIN,
				HEIGHT_CM_MAX,
			) ||
			rangeOn(
				filters.weightEnabled,
				filters.weight,
				WEIGHT_KG_MIN,
				WEIGHT_KG_MAX,
			),
	};
}

function ageFits(
	filters: GridSearchFilters,
	age: number | null | undefined,
): boolean {
	if (!rangeOn(filters.ageEnabled, filters.age, AGE_MIN, AGE_MAX))
		return true;
	// A hidden age is left out, as the server does; unknown can't be told.
	if (age === undefined) return true;
	if (age === null) return false;
	const [min = AGE_MIN, max = AGE_MAX] = filters.age;
	return age >= min && (max >= AGE_MAX || age <= max);
}

/** Filters that the grid tile itself can answer. */
export function passesTile(
	filters: GridSearchFilters,
	profile: RenderedGridProfile,
	nowMs: number,
): boolean {
	if (filters.isFavorite && !profile.isFavorite) return false;
	// Unknown (null) is not taken as offline.
	if (
		filters.isOnline &&
		profile.onlineUntil !== null &&
		profile.onlineUntil <= nowMs
	)
		return false;
	if (!ageFits(filters, profile.age)) return false;
	if (
		filters.photosEnabled &&
		filters.photos.includes("has-photos") &&
		!profile.profilePhotosHashes?.length
	)
		return false;
	if (filters.haventChattedTodayEnabled && profile.hasChattedInLast24Hrs)
		return false;
	return true;
}

function oneOf(
	enabled: boolean,
	values: readonly number[],
	value: number | null | undefined,
): boolean {
	if (!listOn(enabled, values) || value === undefined) return true;
	return values.includes(value ?? NOT_SPECIFIED);
}

function anyOf(
	enabled: boolean,
	values: readonly number[],
	list: readonly number[] | undefined,
): boolean {
	if (!listOn(enabled, values) || list === undefined) return true;
	if (list.length === 0) return values.includes(NOT_SPECIFIED);
	return list.some((value) => values.includes(value));
}

function inRange({
	enabled,
	range,
	min,
	max,
	value,
}: {
	enabled: boolean;
	range: readonly number[];
	min: number;
	max: number;
	value: number | null | undefined;
}): boolean {
	if (!rangeOn(enabled, range, min, max) || value === undefined) return true;
	if (value === null) return false;
	const [low = min, high = max] = range;
	// The ends of the slider mean "or less" / "or more".
	return (low <= min || value >= low) && (high >= max || value <= high);
}

/** Filters answered by the profile's own data (what is known of it). */
export function passesDetails(
	filters: GridSearchFilters,
	details: ProfileDetails,
): boolean {
	return (
		ageFits(filters, details.age) &&
		oneOf(
			filters.positionEnabled,
			filters.positions,
			details.sexualPosition,
		) &&
		oneOf(filters.bodyTypesEnabled, filters.bodyTypes, details.bodyType) &&
		anyOf(filters.tribesEnabled, filters.tribes, details.grindrTribes) &&
		oneOf(
			filters.relationshipStatusesEnabled,
			filters.relationshipStatuses,
			details.relationshipStatus,
		) &&
		oneOf(
			filters.acceptNSFWPicsEnabled,
			filters.acceptNSFWPics,
			details.nsfw,
		) &&
		anyOf(filters.lookingForEnabled, filters.lookingFor, details.lookingFor) &&
		anyOf(filters.meetAtEnabled, filters.meetAt, details.meetAt) &&
		inRange({
			enabled: filters.heightEnabled,
			range: filters.height,
			min: HEIGHT_CM_MIN,
			max: HEIGHT_CM_MAX,
			value: details.height,
		}) &&
		inRange({
			enabled: filters.weightEnabled,
			range: filters.weight,
			min: WEIGHT_KG_MIN,
			max: WEIGHT_KG_MAX,
			// Grindr keeps the weight in grams; the slider is in kilos.
			value:
				details.weight === undefined || details.weight === null
					? details.weight
					: details.weight / 1000,
		})
	);
}
