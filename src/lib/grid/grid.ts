import type z from "zod";

import { registerAccountCache } from "$lib/api/account-caches";
import { getCascadeV4 } from "$lib/api/browse/grid";
import { updateLocation } from "$lib/api/browse/location";
import { TtlCache } from "$lib/api/cache";
import { clearProfileCaches, getProfiles } from "$lib/api/users/profiles";
import { atHomeLocation } from "$lib/entitlements/honduras-hold";
import { coarsenGeohash } from "$lib/model/geohash";
import { isInvisible } from "$lib/presence/presence-gate";
import { now } from "$lib/util/clock";
import type { cascadeV4ResponseFullProfileV1Schema } from "$lib/model/browse/grid/cascade/response/v4";

type CascadeProfileData = z.infer<
	typeof cascadeV4ResponseFullProfileV1Schema
>["data"];

function primaryImageHashes(url: string | null | undefined): string[] | null {
	const hash = url?.split("/").pop();
	return hash ? [hash] : null;
}

export type RenderedGridProfile = {
	type: "rendered";
	id: number;
	displayName: string | null;
	age: number | null | undefined;
	distance: number | null;
	profilePhotosHashes: string[] | null;
	unread: number | null;
	onlineUntil: number | null;
	seen: number | null;
	isFavorite: boolean;
	isVisiting: boolean;
	/** null: not known (loaded without the cascade, which is what tells). */
	isPopular: boolean | null;
	hasChattedInLast24Hrs: boolean;
};

export type LazyGridProfile = {
	type: "lazy";
	id: number;
	unread: number | null;
	isVisiting: boolean;
	/** Only when the cascade said so; loading the profile does not tell. */
	isPopular?: boolean;
};

export type GridProfile = RenderedGridProfile | LazyGridProfile;

function lazyProfile(profile: {
	profileId: number;
	unreadCount?: number | null;
	isVisiting?: boolean | null;
	isPopular?: boolean | null;
}): LazyGridProfile {
	return {
		type: "lazy",
		id: profile.profileId,
		unread: profile.unreadCount ?? null,
		isVisiting: profile.isVisiting ?? false,
		...(typeof profile.isPopular === "boolean" && {
			isPopular: profile.isPopular,
		}),
	};
}

// v4 sends `favorite`/`chatted` on every profile item; their absence marks a
// base-shaped payload, which carries no photo to render from either.
function gridProfile({
	profile,
	carriesAge,
}: {
	profile: CascadeProfileData;
	carriesAge: boolean;
}): GridProfile {
	const { favorite, chatted } = profile;
	if (favorite === undefined || chatted === undefined) {
		return lazyProfile(profile);
	}
	return {
		type: "rendered",
		id: profile.profileId,
		displayName: profile.displayName ?? null,
		age: carriesAge ? (profile.age ?? null) : undefined,
		distance: profile.distanceMeters ?? null,
		profilePhotosHashes: primaryImageHashes(profile.primaryImageUrl),
		unread: profile.unreadCount ?? null,
		onlineUntil: profile.onlineUntil ?? null,
		seen: profile.lastOnline ?? null,
		isFavorite: favorite,
		isVisiting: profile.isVisiting ?? false,
		isPopular: profile.isPopular ?? false,
		hasChattedInLast24Hrs: chatted,
	};
}

export async function getGrid(query: Parameters<typeof getCascadeV4>[0]) {
	// Loading the grid (and the location sent with it) shows you online.
	if (await isInvisible())
		return { items: [] as GridProfile[], nextPage: null, shuffled: false };
	const response = await atHomeLocation(async () => {
		if (query.favorites && !query.pageNumber) {
			await updateLocation({ geohash: query.nearbyGeoHash }).then(
				() => recordStoredLocation(query.nearbyGeoHash),
				(error: unknown) => console.error(error),
			);
		}
		return getCascadeV4(query);
	});
	if (!query.favorites) recordStoredLocation(query.nearbyGeoHash);
	const items: GridProfile[] = [];

	for (const item of response.items) {
		if (
			item.type === "full_profile_v1" ||
			item.type === "partial_profile_v1" ||
			item.type === "smart_boost_profile_v1"
		) {
			items.push(
				gridProfile({
					profile: item.data,
					carriesAge: item.type !== "partial_profile_v1",
				}),
			);
		} else if (item.type === "sponsored_profile_v1") {
			items.push(
				gridProfile({
					profile: item.data.alternativeProfile,
					carriesAge: true,
				}),
			);
		}
	}

	return { items, nextPage: response.nextPage, shuffled: response.shuffled };
}

const profileCache = new TtlCache<number, RenderedGridProfile>({
	ttlMs: 60_000,
});

let storedGeohash: string | null = null;

registerAccountCache({
	reset: () => {
		storedGeohash = null;
	},
});

function recordStoredLocation(geohash: string): void {
	const coarse = coarsenGeohash(geohash);
	if (coarse === storedGeohash) return;
	storedGeohash = coarse;
	clearProfileCaches();
	profileCache.clear();
}

export function getCachedProfile(id: number): RenderedGridProfile | null {
	return profileCache.get(id);
}

export function setCachedProfile(profile: RenderedGridProfile): void {
	profileCache.set(profile.id, profile);
}

export function patchCachedProfile({
	id,
	patch,
}: {
	id: number;
	patch: Partial<RenderedGridProfile>;
}): void {
	profileCache.update(id, (profile) => ({ ...profile, ...patch }));
}

export async function resolveLazyProfile(
	profile: LazyGridProfile,
): Promise<RenderedGridProfile | null> {
	const [resolved] = await getProfiles([profile.id]);
	if (!resolved || resolved.profileId !== profile.id) return null;
	return renderedFrom(profile, resolved);
}

/** Many at once (a few requests instead of one per person). */
export async function resolveLazyProfiles(
	profiles: readonly LazyGridProfile[],
): Promise<RenderedGridProfile[]> {
	if (profiles.length === 0) return [];
	const resolved = await getProfiles(profiles.map((profile) => profile.id));
	const byId = new Map(resolved.map((item) => [item.profileId, item]));
	return profiles.flatMap((profile) => {
		const found = byId.get(profile.id);
		return found ? [renderedFrom(profile, found)] : [];
	});
}

function renderedFrom(
	profile: LazyGridProfile,
	resolved: Awaited<ReturnType<typeof getProfiles>>[number],
): RenderedGridProfile {
	return {
		type: "rendered",
		id: resolved.profileId,
		displayName: resolved.displayName ?? null,
		age: resolved.age,
		distance: resolved.distance ?? null,
		profilePhotosHashes: resolved.medias?.map((m) => m.mediaHash) ?? null,
		unread: profile.unread,
		onlineUntil: resolved.onlineUntil ?? null,
		seen: resolved.seen,
		isFavorite: resolved.isFavorite,
		isVisiting: profile.isVisiting,
		// getProfiles does not carry the cascade's popularity flag: keep what
		// the cascade said for this tile, else it stays unknown (not "no").
		isPopular: profile.isPopular ?? null,
		hasChattedInLast24Hrs:
			resolved.lastChatTimestamp !== null &&
			now() - resolved.lastChatTimestamp < 24 * 60 * 60 * 1000,
	};
}
