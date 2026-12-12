import { untrack } from "svelte";
import type z from "zod";

import { registerAccountCache } from "$lib/api/account-caches";
import { showErrorToast } from "$lib/api/error-toast";
import {
	genderFilterFlag,
	refreshFeatureFlags,
} from "$lib/api/feature-flags-state.svelte";
import { onProfileViewabilityChange } from "$lib/api/users/profile-viewability";
import {
	getProfile,
	getProfiles,
	onProfileEdit,
} from "$lib/api/users/profiles";
import {
	preferencesSnapshot,
	setPreferences,
} from "$lib/app-data/preferences.svelte";
import { autoLocation } from "$lib/location/auto-location";
import { showsOnReturn, staysOnline } from "$lib/presence/presence-gate";
import {
	pushDeeplinkAhead,
	untilPushDeeplinkOpened,
} from "$lib/push/opening-deeplink";
import { visionQueue } from "$lib/search/vision-queue.svelte";
import { now } from "$lib/util/clock";
import { Generation } from "$lib/util/generation";
import { reconciler } from "$lib/util/reconcile";
import { SentinelPaging } from "$lib/util/sentinel-paging.svelte";
import type { cascadeV4QuerySchema } from "$lib/model/browse/grid/cascade/query/v4";
import type { VisionCandidate } from "$lib/search/gemini-search.svelte";
import {
	detailNeeds,
	passesDetails,
	passesTile,
	type ProfileDetails,
} from "./client-filters";
import { type ExtraFilter, ExtraFiltersState } from "./extra-filters.svelte";
import {
	getCachedProfile,
	getGrid,
	type GridProfile,
	type LazyGridProfile,
	patchCachedProfile,
	type RenderedGridProfile,
	resolveLazyProfile,
	resolveLazyProfiles,
	setCachedProfile,
} from "./grid";
import {
	dedupeGridProfiles,
	distanceView,
	indexProfilesById,
	sortByDistance,
} from "./grid-profiles";
import { buildCascadeQuery } from "./grid-query";
import { GridSearchFiltersState } from "./grid-search-filters-state.svelte";
import { swipeDecisions } from "./swipe-decisions.svelte";

const PUSH_DEEPLINK_WAIT_MS = 5000;

function searchKey(value: string): string {
	return value
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.toLocaleLowerCase();
}

/** "Populares", "sin distancia" and "cruzados": kept across restarts. */
const VIEW_FILTERS_KEY = "grid-view-filters-v1";

function savedViewFilters(): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(VIEW_FILTERS_KEY) ?? "{}",
		);
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

class GridState {
	filters = new GridSearchFiltersState({ onQueryChange: () => this.retry() });
	items: GridProfile[] = $state.raw([]);
	hiddenDistanceOnly = $state(savedViewFilters().hiddenDistanceOnly === true);
	popularOnly = $state(savedViewFilters().popularOnly === true);
	crossedOnly = $state(savedViewFilters().crossedOnly === true);
	/** "Más filtros" (each device keeps its own choice). */
	readonly extra = new ExtraFiltersState("grid-extra-filters-v1");
	searchText = $state("");
	descriptions = $state.raw<Record<number, string>>({});
	searchingDescriptions = $state(false);
	descriptionSearchErrors = $state(false);
	#descriptionSearchGeneration = 0;
	readonly profiles: GridProfile[] = $derived.by(() => {
		const query = searchKey(this.searchText.trim());
		// Photo matches (Gemini) found so far for exactly this search text.
		const visionMatches = visionQueue.matchesFor(this.searchText);
		const deduped = dedupeGridProfiles(this.items).filter(
			(profile) =>
				!query ||
				profile.type === "lazy" ||
				visionMatches?.has(profile.id) ||
				searchKey(profile.displayName ?? "").includes(query) ||
				searchKey(this.descriptions[profile.id] ?? "").includes(query),
		);
		// The crossed list shows exactly the profiles hidden by a cross.
		if (this.crossedOnly) {
			return sortByDistance(
				deduped.filter((profile) => swipeDecisions.isNope(profile.id)),
			);
		}
		return distanceView({
			profiles: deduped.filter(
				(profile) =>
					!swipeDecisions.isNope(profile.id) &&
					this.extra.passes(profile.id) &&
					// The server skips some search filters (and people brought
					// in from afar never went through them): checked here too.
					this.#passesSearchFilters(profile) &&
					// Only hidden when known not to be popular: lazy items stay
					// until they resolve, and a tile loaded without the cascade
					// (which is what tells) stays too.
					(!this.popularOnly ||
						profile.type !== "rendered" ||
						profile.isPopular !== false),
			),
			hiddenDistanceOnly: this.hiddenDistanceOnly,
		});
	});
	nextPage: number | null = $state(0);
	readonly paging = new SentinelPaging({
		loadPage: (page) => this.#loadPage(page),
		cursor: () => this.nextPage || null,
	});
	loading = $state(false);
	refreshing = $state(false);
	error: Error | null = $state(null);
	viewActive = false;

	get errorMessage(): string | null {
		return this.error?.message ?? null;
	}
	currentQuery: z.infer<typeof cascadeV4QuerySchema> | null = null;
	scrollY = 0;
	revealProfileId: number | null = null;

	#geohash: string | null = null;
	#retargeted: string | null = null;
	#stale = false;
	#resolvingIds = new Set<number>();
	#firstPageIds = new Set<number>();
	#generation = new Generation();
	#startOverListeners = new Set<() => void>();
	#indexById = $derived(indexProfilesById(this.profiles));

	indexInProfiles(profileId: number): number {
		return this.#indexById.get(profileId) ?? -1;
	}

	profileById(profileId: number): GridProfile | null {
		return this.profiles[this.indexInProfiles(profileId)] ?? null;
	}

	consumeReveal(): number | null {
		const profileId = this.revealProfileId;
		this.revealProfileId = null;
		return profileId;
	}

	setFavorite({
		profileId,
		isFavorite,
	}: {
		profileId: number;
		isFavorite: boolean;
	}): void {
		patchCachedProfile({ id: profileId, patch: { isFavorite } });
		if (this.profileById(profileId)?.type !== "rendered") return;
		this.items = this.items.map((item) =>
			item.id === profileId && item.type === "rendered"
				? { ...item, isFavorite }
				: item,
		);
	}

	removeProfile(profileId: number): void {
		if (this.indexInProfiles(profileId) === -1) return;
		this.items = this.items.filter((item) => item.id !== profileId);
	}

	toggleHiddenDistanceOnly(): void {
		this.hiddenDistanceOnly = !this.hiddenDistanceOnly;
		this.#saveViewFilters();
		this.#resetScrollToTop();
	}

	togglePopularOnly(): void {
		this.popularOnly = !this.popularOnly;
		this.#saveViewFilters();
		this.#resetScrollToTop();
	}

	toggleCrossedOnly(): void {
		this.crossedOnly = !this.crossedOnly;
		this.#saveViewFilters();
		this.#resetScrollToTop();
	}

	#saveViewFilters(): void {
		try {
			localStorage.setItem(
				VIEW_FILTERS_KEY,
				JSON.stringify({
					hiddenDistanceOnly: this.hiddenDistanceOnly,
					popularOnly: this.popularOnly,
					crossedOnly: this.crossedOnly,
				}),
			);
		} catch {
			/* kept for this session */
		}
	}

	/**
	 * The search filters that can be checked here: on the tile, and on the
	 * profile data read for the filters that need it. A tile not loaded yet,
	 * or whose data isn't read yet, passes until it is.
	 */
	#passesSearchFilters(profile: GridProfile): boolean {
		const filters = this.filters.value;
		if (filters === null || profile.type !== "rendered") return true;
		if (!passesTile(filters, profile, now())) return false;
		const details = this.#details.get(profile.id);
		return details === undefined || passesDetails(filters, details);
	}

	/** Profile data the filters need, by profile (kept while the app runs). */
	#details = $state.raw(new Map<number, ProfileDetails>());
	#detailsLoading = new Set<number>();

	#addDetails(entries: [number, ProfileDetails][]): void {
		if (entries.length === 0) return;
		const next = new Map(this.#details);
		for (const [id, details] of entries) next.set(id, details);
		this.#details = next;
	}

	/**
	 * Read what the filters that are on need (position, body, height…) for
	 * every loaded tile that doesn't have it yet. Called whenever the filters
	 * or the tiles change; does nothing when there is nothing to read.
	 */
	async loadFilterDetails(): Promise<void> {
		const filters = this.filters.value;
		if (filters === null) return;
		const need = detailNeeds(filters);
		if (!need.short && !need.full) return;
		const ids = dedupeGridProfiles(this.items)
			.filter((item) => item.type === "rendered")
			.map((item) => item.id)
			.filter((id) => {
				if (this.#detailsLoading.has(id)) return false;
				const known = this.#details.get(id);
				return known === undefined || (need.full && !known.full);
			});
		if (ids.length === 0) return;
		for (const id of ids) this.#detailsLoading.add(id);
		try {
			if (!need.full) {
				// Position comes with the short profile: 30 per request.
				for (let start = 0; start < ids.length; start += 90) {
					const chunk = ids.slice(start, start + 90);
					try {
						const found = await getProfiles(chunk);
						this.#addDetails(
							found.map((profile): [number, ProfileDetails] => [
								profile.profileId,
								{
									age: profile.age,
									sexualPosition: profile.sexualPosition ?? null,
									full: false,
								},
							]),
						);
					} catch (error) {
						console.error("[grid] filter data failed", error);
					}
				}
				return;
			}
			// The rest only comes with the whole profile: one each, a few at
			// a time, saved in groups so the grid doesn't redraw every time.
			const queue = [...ids];
			let pending: [number, ProfileDetails][] = [];
			await Promise.all(
				Array.from({ length: 4 }, async () => {
					for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
						try {
							const profile = await getProfile(id);
							pending.push([
								id,
								{
									age: profile.age,
									sexualPosition: profile.sexualPosition ?? null,
									bodyType: profile.bodyType,
									grindrTribes: profile.grindrTribes,
									height: profile.height,
									weight: profile.weight,
									relationshipStatus: profile.relationshipStatus,
									lookingFor: profile.lookingFor,
									meetAt: profile.meetAt ?? [],
									nsfw: profile.nsfw,
									full: true,
								},
							]);
							if (pending.length >= 8) {
								this.#addDetails(pending);
								pending = [];
							}
						} catch (error) {
							console.error("[grid] filter data failed", id, error);
						}
					}
				}),
			);
			this.#addDetails(pending);
		} finally {
			for (const id of ids) this.#detailsLoading.delete(id);
		}
	}

	toggleExtraFilter(name: ExtraFilter): void {
		this.extra.toggle(name);
		this.#resetScrollToTop();
	}

	#resetScrollToTop(): void {
		this.scrollY = 0;
		untrack(() => {
			for (const listener of this.#startOverListeners) listener();
		});
	}

	onStartOver(listener: () => void): () => void {
		this.#startOverListeners.add(listener);
		return () => {
			this.#startOverListeners.delete(listener);
		};
	}

	load(geohash: string): void {
		if (untrack(() => this.#retargeted === geohash)) return;
		if (untrack(() => this.#geohash === geohash && this.items.length > 0))
			return;
		this.#geohash = geohash;
		if (untrack(staysOnline)) {
			this.#startOver(geohash);
			return;
		}
		this.loading = true;
		void this.#startOverUnlessOpeningPush(geohash);
	}

	async #startOverUnlessOpeningPush(geohash: string): Promise<void> {
		const generation = this.#generation.next();
		const ahead = await pushDeeplinkAhead();
		if (ahead) await untilPushDeeplinkOpened({ ms: PUSH_DEEPLINK_WAIT_MS });
		if (this.#generation.isStale(generation) || this.#geohash !== geohash)
			return;
		if (!ahead || this.viewActive) this.#startOver(geohash);
		else this.loading = false;
	}

	retry(): void {
		if (!this.#geohash) return;
		this.#startOver(this.#geohash);
	}

	#startOver(geohash: string): void {
		this.#reset();
		this.scrollY = 0;
		untrack(() => {
			for (const listener of this.#startOverListeners) listener();
		});
		void this.#fetchProfiles(geohash);
	}

	async refreshOrDefer({ attended }: { attended: boolean }): Promise<void> {
		if (
			staysOnline() ||
			(attended && (await showsOnReturn({ viewActive: this.viewActive })))
		)
			return this.refresh();
		this.#stale = true;
	}

	catchUpOnResume(): Promise<void> {
		return this.#stale
			? this.refreshOrDefer({ attended: true })
			: Promise.resolve();
	}

	attachView(): () => void {
		this.viewActive = true;
		untrack(() => {
			if (this.#stale && !this.loading) void this.refresh();
		});
		return () => {
			this.viewActive = false;
		};
	}

	async refresh({
		background = false,
		keepLoadedPages = true,
	} = {}): Promise<void> {
		const geohash = this.#geohash ?? preferencesSnapshot().geohash;
		if (!geohash || this.refreshing) return;
		this.#geohash = geohash;
		this.refreshing = true;
		try {
			await this.#fetchProfiles(geohash, {
				silent: true,
				background,
				sampleLocation: !background || this.viewActive,
				keepLoadedPages,
			});
		} finally {
			this.refreshing = false;
		}
	}

	#reset(): void {
		this.items = [];
		this.nextPage = 0;
		this.loading = true;
		this.error = null;
		this.currentQuery = null;
		this.revealProfileId = null;
		this.#resolvingIds.clear();
		this.#firstPageIds.clear();
		// Their tiles went with the rest; whoever asked for them asks again
		// once the grid is loaded. (Written without reading it first: this
		// runs inside the effect that loads the grid.)
		this.#included = new Set();
	}

	reset(): void {
		this.#generation.next();
		this.cancelDescriptionSearch();
		this.descriptions = {};
		this.descriptionSearchErrors = false;
		this.#reset();
		this.searchText = "";
		this.hiddenDistanceOnly = false;
		this.popularOnly = false;
		this.crossedOnly = false;
		this.#saveViewFilters();
		this.#stale = false;
		this.loading = false;
		this.refreshing = false;
		this.scrollY = 0;
		this.#geohash = null;
		this.#retargeted = null;
		this.filters.reset();
	}

	cancelDescriptionSearch(): void {
		this.#descriptionSearchGeneration++;
		this.searchingDescriptions = false;
	}

	async searchLoadedDescriptions(ids: readonly number[]): Promise<void> {
		const generation = ++this.#descriptionSearchGeneration;
		this.searchingDescriptions = true;
		this.descriptionSearchErrors = false;
		try {
			for (const id of [...new Set(ids)].slice(0, 200)) {
				if (generation !== this.#descriptionSearchGeneration) return;
				if (Object.hasOwn(this.descriptions, id)) continue;
				try {
					const profile = await getProfile(id);
					if (generation !== this.#descriptionSearchGeneration)
						return;
					this.descriptions = {
						...this.descriptions,
						[id]: profile.aboutMe ?? "",
					};
				} catch (error) {
					console.error(
						"Unable to search a profile description",
						error,
					);
					if (generation === this.#descriptionSearchGeneration)
						this.descriptionSearchErrors = true;
				}
			}
		} finally {
			if (generation === this.#descriptionSearchGeneration)
				this.searchingDescriptions = false;
		}
	}

	// Queue a search by what's in the profile photos, limited to a radius
	// (metres), using the user's Gemini key. It runs in the background; its
	// matches show up in the grid whenever the search text equals its query.
	async queuePhotoSearch({
		query = this.searchText,
		radiusMetres = 20000,
		thumbs = false,
	}: {
		query?: string;
		/** null = every loaded profile, whatever the distance. */
		radiusMetres?: number | null;
		thumbs?: boolean;
	} = {}): Promise<"added" | "duplicate" | "nothing"> {
		if (query.trim() !== "" && visionQueue.isPending(query))
			return "duplicate";
		// Tiles not scrolled into view yet have no photo to look at: load
		// them first, so the search covers everyone in the grid.
		await this.resolveAllLazy();
		const candidates: VisionCandidate[] = dedupeGridProfiles(this.items)
			.map((profile): VisionCandidate | null =>
				profile.type === "rendered" &&
				(radiusMetres === null ||
					(profile.distance !== null &&
						profile.distance <= radiusMetres)) &&
				profile.profilePhotosHashes?.[0]
					? {
							id: profile.id,
							mediaHash: profile.profilePhotosHashes[0],
							more: profile.profilePhotosHashes.slice(1, 3),
						}
					: null,
			)
			.filter(
				(candidate): candidate is VisionCandidate => candidate !== null,
			);
		return visionQueue.enqueue({ query, candidates, thumbs });
	}

	async #loadPage(page: number): Promise<void> {
		const generation = this.#generation.current;
		const query = this.currentQuery;
		if (query === null) return;
		const isCurrent = () =>
			!this.#generation.isStale(generation) &&
			query === this.currentQuery;
		const result = await getGrid({ ...query, pageNumber: page }).catch(
			(error: unknown) => {
				if (isCurrent()) throw error;
				return null;
			},
		);
		if (result === null || !isCurrent()) return;
		const mine = this.#claimIncluded(result.items);
		const loadedIds = new Set(this.items.map((item) => item.id));
		this.items = [
			...this.items.map((item) => mine.get(item.id) ?? item),
			...result.items.filter((item) => !loadedIds.has(item.id)),
		];
		this.nextPage = result.nextPage;
	}

	/**
	 * Put these people in the grid even if they aren't nearby (for "mostrar
	 * solo a los que les hablé…"); they load like any other tile.
	 */
	#included = $state.raw(new Set<number>());

	/** Take back out the people `includeProfiles` added from afar. */
	dropIncluded(): void {
		if (this.#included.size === 0) return;
		const added = this.#included;
		this.#included = new Set();
		this.items = this.items.filter((item) => !added.has(item.id));
	}

	/**
	 * A page of the nearby list brought someone who was here "from afar": they
	 * are nearby after all, so they stop counting as brought in (or turning
	 * "Mostrar solo…" off would take them out of the normal grid). Returns the
	 * tile to show for each: the one already loaded, with what only the nearby
	 * list tells; else the nearby list's own.
	 */
	#claimIncluded(page: readonly GridProfile[]): Map<number, GridProfile> {
		const claimed = new Map<number, GridProfile>();
		if (this.#included.size === 0) return claimed;
		const current = new Map(this.items.map((item) => [item.id, item]));
		for (const item of page) {
			if (!this.#included.has(item.id)) continue;
			const had = current.get(item.id);
			claimed.set(
				item.id,
				item.type === "lazy" && had?.type === "rendered"
					? {
							...had,
							unread: item.unread,
							isVisiting: item.isVisiting,
							isPopular: item.isPopular ?? had.isPopular,
						}
					: item,
			);
		}
		if (claimed.size > 0)
			this.#included = new Set(
				[...this.#included].filter((id) => !claimed.has(id)),
			);
		return claimed;
	}

	/**
	 * People brought in from afar, as last loaded this session, so turning a
	 * "Mostrar solo…" filter on again shows them at once (then refreshes).
	 */
	#includedSeen = new Map<number, RenderedGridProfile>();

	includeProfiles(ids: readonly number[]): void {
		const have = new Set(this.items.map((item) => item.id));
		const missing = ids.filter(
			(id) => !have.has(id) && !swipeDecisions.isNope(id),
		);
		if (missing.length === 0) return;
		this.#included = new Set([...this.#included, ...missing]);
		const toLoad: LazyGridProfile[] = [];
		const added = missing.map((id): GridProfile => {
			const lazy: LazyGridProfile = {
				type: "lazy",
				id,
				unread: null,
				isVisiting: false,
			};
			const fresh = getCachedProfile(id);
			if (fresh) return fresh;
			toLoad.push(lazy);
			return this.#includedSeen.get(id) ?? lazy;
		});
		this.items = [...this.items, ...added];
		void this.#fillIncluded(toLoad);
	}

	// Load the people brought in from afar in batches of 50, a few batches at
	// a time, instead of one request per tile as each scrolls into view.
	async #fillIncluded(lazy: LazyGridProfile[]): Promise<void> {
		const generation = this.#generation.current;
		const chunks: LazyGridProfile[][] = [];
		for (let start = 0; start < lazy.length; start += 50)
			chunks.push(lazy.slice(start, start + 50));
		const loadChunk = async (chunk: LazyGridProfile[]) => {
			try {
				const resolved = await resolveLazyProfiles(chunk);
				if (this.#generation.isStale(generation)) return;
				const byId = new Map(
					resolved.map((profile) => [profile.id, profile]),
				);
				let changed = false;
				const next = this.items.map((item) => {
					const found = byId.get(item.id);
					if (!found) return item;
					setCachedProfile(found);
					this.#includedSeen.set(found.id, found);
					changed = true;
					return found;
				});
				if (changed) this.items = next;
			} catch (error) {
				// The tiles still load one by one as before.
				console.error("[grid] batch load failed", error);
			}
		};
		await Promise.all(
			Array.from({ length: 3 }, async () => {
				for (let chunk = chunks.shift(); chunk; chunk = chunks.shift())
					await loadChunk(chunk);
			}),
		);
	}

	#resolvingAll: Promise<void> | null = null;

	/**
	 * Load every tile that is still a placeholder (in batches), instead of
	 * waiting for each to scroll into view. Searches need it: a placeholder
	 * has no name or photo to match.
	 */
	resolveAllLazy(): Promise<void> {
		this.#resolvingAll ??= (async () => {
			try {
				const lazy = this.items.filter(
					(item): item is LazyGridProfile =>
						item.type === "lazy" &&
						!this.#resolvingIds.has(item.id),
				);
				if (lazy.length > 0) await this.#fillIncluded(lazy);
			} finally {
				this.#resolvingAll = null;
			}
		})();
		return this.#resolvingAll;
	}

	async resolveProfile(id: number): Promise<void> {
		if (this.#resolvingIds.has(id)) return;
		this.#resolvingIds.add(id);
		const generation = this.#generation.current;
		try {
			const item = this.items.find((i) => i.id === id);
			if (!item || item.type !== "lazy") return;

			const cached = getCachedProfile(id);
			if (cached) {
				const idx = this.items.findIndex((i) => i.id === id);
				if (idx !== -1) this.items = this.items.with(idx, cached);
				return;
			}

			const resolved = await resolveLazyProfile(item);
			if (this.#generation.isStale(generation)) return;
			const idx = this.items.findIndex((i) => i.id === id);
			if (idx === -1) return;
			if (resolved) {
				setCachedProfile(resolved);
				this.items = this.items.with(idx, resolved);
			} else {
				this.removeProfile(id);
			}
		} catch (error) {
			console.error(id, error);
			showErrorToast({ label: "Failed to load profile", error });
		} finally {
			this.#resolvingIds.delete(id);
		}
	}

	async #withLiveLocation(
		geohash: string,
		generation: number,
		background: boolean,
	): Promise<string> {
		const resolved = await autoLocation.resolveGeohash(geohash, {
			background,
		});
		if (this.#generation.isStale(generation) || resolved === geohash)
			return geohash;
		this.#geohash = resolved;
		this.#retargeted = resolved;
		setPreferences({ geohash: resolved }).catch((error: unknown) =>
			console.error(error),
		);
		return resolved;
	}

	async #fetchProfiles(
		requestedGeohash: string,
		opts?: {
			silent?: boolean;
			background?: boolean;
			sampleLocation?: boolean;
			keepLoadedPages?: boolean;
		},
	): Promise<void> {
		const generation = this.#generation.next();
		this.#retargeted = null;
		this.#stale = false;
		try {
			await this.filters.ready;
			if (this.#generation.isStale(generation)) return;
			const [geohash] = await Promise.all([
				(opts?.sampleLocation ?? true)
					? this.#withLiveLocation(
							requestedGeohash,
							generation,
							opts?.background ?? false,
						)
					: requestedGeohash,
				this.filters.resolveTagKeys(),
				refreshFeatureFlags(),
			]);
			if (this.#generation.isStale(generation)) return;
			const query = buildCascadeQuery({
				geohash,
				filters: this.filters.value,
				genderFilterFlag: genderFilterFlag(),
			});
			const result = await getGrid(query);
			if (this.#generation.isStale(generation)) return;
			this.currentQuery = query;
			this.#resolvingIds.clear();
			const firstPageIds = new Set(result.items.map((item) => item.id));
			// Someone brought in from afar who is on this page is nearby
			// after all (see #claimIncluded).
			const mine = this.#claimIncluded(result.items);
			const firstPage = result.items.map(
				(item) => mine.get(item.id) ?? item,
			);
			// The people brought in for "Mostrar solo…" stay whatever the
			// refresh does with the pages: nothing brings them back otherwise.
			const included = this.items.filter(
				(item) =>
					this.#included.has(item.id) && !firstPageIds.has(item.id),
			);
			const laterPages =
				opts?.keepLoadedPages && geohash === requestedGeohash
					? this.items.filter(
							(item) =>
								!this.#firstPageIds.has(item.id) &&
								!firstPageIds.has(item.id) &&
								!this.#included.has(item.id),
						)
					: [];
			this.#firstPageIds = firstPageIds;
			this.items = [...firstPage, ...laterPages, ...included];
			if (laterPages.length === 0) this.nextPage = result.nextPage;
			this.paging.rearm();
			this.error = null;
			this.loading = false;
		} catch (err) {
			if (this.#generation.isStale(generation)) return;
			console.error(err);
			this.loading = false;
			// A quiet failure is fine while there is something to show. With
			// nothing (this refresh took over from a load that had emptied
			// the grid), staying quiet would read as "nobody around".
			if (opts?.background && this.items.length > 0) return;
			if (opts?.silent && !opts.background) {
				showErrorToast({
					label: "Failed to refresh profiles",
					error: err,
					onRetry: () =>
						void this.refresh({
							keepLoadedPages: opts.keepLoadedPages,
						}),
				});
				return;
			}
			this.error =
				err instanceof Error
					? err
					: new Error("Failed to fetch profiles", { cause: err });
		}
	}
}

export const gridState = new GridState();

registerAccountCache({ reset: () => gridState.reset() });
reconciler.subscribe(
	(cause) => gridState.refreshOrDefer({ attended: cause === "resume" }),
	{ onFoldedResume: () => gridState.catchUpOnResume() },
);
onProfileEdit(({ profileId, patch }) => {
	if (patch.isFavorite === undefined) return;
	gridState.setFavorite({ profileId, isFavorite: patch.isFavorite });
});
onProfileViewabilityChange(({ profileId, viewable }) => {
	if (viewable) void gridState.refreshOrDefer({ attended: false });
	else gridState.removeProfile(profileId);
});
