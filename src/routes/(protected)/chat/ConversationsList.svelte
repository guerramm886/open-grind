<script lang="ts" module>
	import {
		getProfile,
		mergeProfileEditIntoCaches,
	} from "$lib/api/users/profiles";

	// Ages for the chat list's age filter. Kept here, outside the component,
	// so opening the list again does not start from nothing. null is someone
	// who hides their age; a lookup that failed is not kept (it is tried
	// again later, a few times at most).
	const AGE_LOOKUP_TRIES = 3;
	const AGE_RETRY_MS = 30_000;
	let ages = $state.raw<Record<number, number | null>>({});
	const ageQueue: number[] = [];
	const ageQueued = new Set<number>();
	const ageFailures = new Map<number, { count: number; at: number }>();
	let ageWorkers = 0;
	function ensureAge(profileId: number) {
		if (profileId in ages || ageQueued.has(profileId)) return;
		const failure = ageFailures.get(profileId);
		if (
			failure &&
			(failure.count >= AGE_LOOKUP_TRIES ||
				Date.now() - failure.at < AGE_RETRY_MS)
		)
			return;
		ageQueued.add(profileId);
		ageQueue.push(profileId);
		while (ageWorkers < 3 && ageQueue.length > 0) {
			ageWorkers += 1;
			void (async () => {
				for (
					let id = ageQueue.shift();
					id !== undefined;
					id = ageQueue.shift()
				) {
					try {
						const age = (await getProfile(id)).age ?? null;
						ages = { ...ages, [id]: age };
						ageFailures.delete(id);
					} catch {
						// Still unknown (not "hides their age"): asked again
						// the next time the list needs it.
						ageFailures.set(id, {
							count: (ageFailures.get(id)?.count ?? 0) + 1,
							at: Date.now(),
						});
					}
					ageQueued.delete(id);
				}
				ageWorkers -= 1;
			})();
		}
	}
</script>

<script lang="ts">
	import { onDestroy, tick, untrack } from "svelte";
	import { toast } from "svelte-sonner";

	import {
		addFavoriteUser,
		removeFavoriteUser,
	} from "$lib/api/users/favorites";
	import { getConversations } from "$lib/chat/conversations-context.svelte";
	import { chatVault } from "$lib/chat/chat-vault.svelte";
	import { messageSearch } from "$lib/chat/message-search.svelte";
	import ApiErrorDisplay from "$lib/components/feedback/ApiErrorDisplay.svelte";
	import DataRefreshControl from "$lib/components/feedback/DataRefreshControl.svelte";
	import ScrollToTopButton from "$lib/components/shared/ScrollToTopButton.svelte";
	import Skeleton from "$lib/components/ui/skeleton/skeleton.svelte";
	import { ExtraFiltersState } from "$lib/grid/extra-filters.svelte";
	import { swipeDecisions } from "$lib/grid/swipe-decisions.svelte";
	import { dismissOnBackGesture } from "$lib/platform/back-gesture-event.svelte";
	import { receivedArchive } from "$lib/received/archive.svelte";
	import { below } from "$lib/util/breakpoints.svelte";
	import { leaveDeletedPages } from "$lib/util/deleted-pages";
	import { restoreScrollOnce } from "$lib/util/scroll-restore.svelte";
	import { SelectionSet } from "$lib/util/selection.svelte";
	import type { ConversationsState } from "$lib/chat/conversations-state.svelte";
	import ConversationsPagingTail from "./ConversationsPagingTail.svelte";
	import ConversationsSelectionBar from "./ConversationsSelectionBar.svelte";
	import DeleteConversationsDialog from "./DeleteConversationsDialog.svelte";
	import ConversationsFilters from "./filters/ConversationsFilters.svelte";
	import LazyConversation from "./LazyConversation.svelte";
	import { MountQueue } from "./mount-queue";

	let {
		covered = false,
		filtersLocked = false,
		class: className,
	}: {
		covered?: boolean;
		filtersLocked?: boolean;
		class?: import("svelte/elements").ClassValue;
	} = $props();

	const EAGER_COUNT = 10;

	const conversations: ConversationsState = getConversations();
	const sortKey = `conversation-sort-${conversations.ourProfileId}`;
	let sortOrder = $state<"recent" | "distance">("recent");
	try {
		if (localStorage.getItem(sortKey) === "distance")
			sortOrder = "distance";
	} catch {
		/* Storage may be unavailable. */
	}
	const crossedKey = `conversation-hide-crossed-${conversations.ourProfileId}`;
	// Crossed-out people are hidden by default, like a block; the toggle lets
	// you reveal them.
	let hideCrossed = $state(true);
	try {
		if (localStorage.getItem(crossedKey) === "0") hideCrossed = false;
	} catch {
		/* Storage may be unavailable. */
	}
	function toggleHideCrossed() {
		hideCrossed = !hideCrossed;
		try {
			localStorage.setItem(crossedKey, hideCrossed ? "1" : "0");
		} catch {
			/* Keep it for this session. */
		}
	}

	let searchQuery = $state("");

	// Words found inside the chats (see message-search). The index is kept
	// up to date slowly in the background while the list is open.
	let typedQuery = $state("");
	$effect(() => {
		const text = searchQuery;
		const timer = setTimeout(() => (typedQuery = text.trim()), 300);
		return () => clearTimeout(timer);
	});
	const messageHits = $derived(
		typedQuery.length >= 3 ? messageSearch.search(typedQuery) : [],
	);
	$effect(() => {
		void messageSearch.load();
		const id = conversations.ourProfileId;
		const timer = setTimeout(
			() =>
				// With a key remembered, the locked copy follows what was read.
				void messageSearch.update(id).then(() => chatVault.autoSave()),
			8000,
		);
		return () => clearTimeout(timer);
	});
	const hitDate = (at: number) =>
		new Date(at).toLocaleDateString("es-AR", {
			day: "numeric",
			month: "short",
			year: "2-digit",
		});

	// "Más filtros", the same switches as in the grid (own choice here).
	const extraFilters = new ExtraFiltersState(
		`chat-extra-filters-${conversations.ourProfileId}`,
	);

	// Age, apart from "Más filtros". Chats don't carry it: each profile is
	// read once, a few at a time, only while the filter is on.
	const ageKey = `chat-age-filter-${conversations.ourProfileId}`;
	let ageFilterOn = $state(false);
	let ageMin = $state(18);
	let ageMax = $state(99);
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(ageKey) ?? "{}");
		if (typeof saved === "object" && saved !== null) {
			const s = saved as Record<string, unknown>;
			if (typeof s.on === "boolean") ageFilterOn = s.on;
			if (typeof s.min === "number") ageMin = s.min;
			if (typeof s.max === "number") ageMax = s.max;
		}
	} catch {
		/* Storage may be unavailable. */
	}
	$effect(() => {
		const value = JSON.stringify({
			on: ageFilterOn,
			min: ageMin,
			max: ageMax,
		});
		try {
			localStorage.setItem(ageKey, value);
		} catch {
			/* Keep it for this session. */
		}
	});
	// The age boxes give null (not a number) while empty: the bound stands in.
	const ageBound = (value: unknown, fallback: number) =>
		typeof value === "number" && Number.isFinite(value) ? value : fallback;
	$effect(() => {
		if (!ageFilterOn) return;
		for (const entry of conversations.entries) {
			const profileId = entry.data.participants[0]?.profileId;
			if (profileId !== undefined) untrack(() => ensureAge(profileId));
		}
	});

	const orderedEntries = $derived.by(() => {
		// One row per chat: a chat that moved while the pages loaded could
		// come twice, and the whole list then failed ("each_key_duplicate").
		const seenIds = new Set<string>();
		const unique = conversations.entries.filter((entry) => {
			const id = entry.data.conversationId;
			if (seenIds.has(id)) return false;
			seenIds.add(id);
			return true;
		});
		let base =
			sortOrder === "recent"
				? unique
				: unique.toSorted(
						(a, b) =>
							(a.data.participants[0]?.distanceMetres ??
								Infinity) -
							(b.data.participants[0]?.distanceMetres ??
								Infinity),
					);
		if (hideCrossed) {
			base = base.filter((entry) => {
				const profileId = entry.data.participants[0]?.profileId;
				return (
					profileId === undefined || !swipeDecisions.isNope(profileId)
				);
			});
		}
		if (extraFilters.activeCount > 0) {
			base = base.filter((entry) => {
				const profileId = entry.data.participants[0]?.profileId;
				if (profileId === undefined) return false;
				// Whose the last message is, live from the chat list.
				const sender = entry.data.preview?.senderId;
				const lastFromUs =
					typeof sender === "number"
						? sender === conversations.ourProfileId
						: entry.data.unreadCount > 0
							? false
							: null;
				return extraFilters.passes(profileId, { lastFromUs });
			});
		}
		if (ageFilterOn) {
			const min = ageBound(ageMin, 18);
			const max = ageBound(ageMax, 99);
			base = base.filter((entry) => {
				const profileId = entry.data.participants[0]?.profileId;
				if (profileId === undefined) return false;
				const age = ages[profileId];
				// Not looked up yet (or the lookup failed): they stay until
				// it is known. Someone who hides their age (null) is left out.
				if (age === undefined) return true;
				return age !== null && age >= min && age <= max;
			});
		}
		const query = searchQuery.trim().toLowerCase();
		if (query !== "") {
			base = base.filter((entry) =>
				entry.data.name.toLowerCase().includes(query),
			);
		}
		return base;
	});
	function setSortOrder(value: string) {
		sortOrder = value === "distance" ? "distance" : "recent";
		try {
			localStorage.setItem(sortKey, sortOrder);
		} catch {
			/* Keep it for this session. */
		}
	}
	const mobile = below("split");
	const mountQueue = new MountQueue();

	onDestroy(() => mountQueue.destroy());

	$effect(() => {
		if (!covered) conversations.noteListViewed();
	});

	let container: HTMLDivElement | null = $state(null);

	restoreScrollOnce({ container: () => container, state: conversations });

	const selection = new SelectionSet<string>();
	let selecting = $state(false);
	let deleteDialogOpen = $state(false);
	let deleteIds: string[] = $state([]);

	async function compensateScroll() {
		if (!container) return;
		const paddingBefore = parseFloat(
			getComputedStyle(container).paddingTop,
		);
		const scrollBefore = container.scrollTop;
		await tick();
		if (!container) return;
		const delta =
			parseFloat(getComputedStyle(container).paddingTop) - paddingBefore;
		if (delta !== 0) {
			container.scrollTop = Math.max(0, scrollBefore + delta);
		}
	}

	const selectedEntries = $derived(
		conversations.entries.filter((entry) =>
			selection.has(entry.data.conversationId),
		),
	);
	const allPinned = $derived(
		selectedEntries.length > 0 &&
			selectedEntries.every((entry) => entry.data.pinned),
	);
	const allMuted = $derived(
		selectedEntries.length > 0 &&
			selectedEntries.every((entry) => entry.data.muted),
	);

	function enterSelection(conversationId: string) {
		if (!selecting) {
			selecting = true;
			void compensateScroll();
		}
		selection.add(conversationId);
	}

	function exitSelection() {
		if (selecting) {
			selecting = false;
			void compensateScroll();
		}
		selection.clear();
	}

	$effect(() => {
		if (selecting && (!mobile.current || covered || selection.size === 0)) {
			exitSelection();
		}
	});

	$effect(() => {
		if (!selecting) return;
		const known = new Set(
			conversations.entries.map((entry) => entry.data.conversationId),
		);
		for (const conversationId of selection.values()) {
			if (!known.has(conversationId)) selection.delete(conversationId);
		}
	});

	dismissOnBackGesture({
		active: () => selecting,
		dismiss: exitSelection,
		layer: "screen",
	});
	dismissOnBackGesture({
		active: () => deleteDialogOpen,
		dismiss: () => {
			deleteDialogOpen = false;
		},
	});

	function pinSelected() {
		const conversationIds = selection.values();
		const pinned = !allPinned;
		exitSelection();
		void conversations.setPinned({ conversationIds, pinned });
	}

	function muteSelected() {
		const conversationIds = selection.values();
		const muted = !allMuted;
		exitSelection();
		void conversations.setMuted({ conversationIds, muted });
	}

	// Star, cross and undo for everyone selected. The selection stays open
	// afterwards so "deshacer" can reverse it on the same people.
	type Batch =
		| { kind: "star" | "unstar" | "uncross"; ids: number[] }
		| { kind: "cross"; ids: number[]; unstarred: number[] };

	const selectedPeople = $derived(
		selectedEntries.flatMap((entry) => {
			const profileId = entry.data.participants[0]?.profileId;
			return profileId === undefined
				? []
				: [
						{
							profileId,
							conversationId: entry.data.conversationId,
							favorite: entry.data.favorite,
						},
					];
		}),
	);
	const allStarred = $derived(
		selectedPeople.length > 0 &&
			selectedPeople.every((person) => person.favorite),
	);
	const allCrossed = $derived(
		selectedPeople.length > 0 &&
			selectedPeople.every((person) =>
				swipeDecisions.isNope(person.profileId),
			),
	);
	let lastBatch = $state<Batch | null>(null);
	let batchBusy = $state(false);
	let crossConfirm = $state<{ people: number; saved: number } | null>(null);

	$effect(() => {
		if (!selecting) lastBatch = null;
	});

	function people(count: number): string {
		return count === 1 ? "1 persona" : `${count} personas`;
	}

	/** Set or clear the star one by one; returns who actually changed. */
	async function setStars(ids: number[], value: boolean): Promise<number[]> {
		const done: number[] = [];
		for (const profileId of ids) {
			try {
				if (value) await addFavoriteUser({ profileId });
				else await removeFavoriteUser({ profileId });
				mergeProfileEditIntoCaches({
					cacheProfileId: profileId,
					patch: { isFavorite: value },
				});
				done.push(profileId);
			} catch (error) {
				console.error(error);
			}
		}
		if (done.length < ids.length)
			toast.error(
				`No se pudo cambiar la estrella de ${people(ids.length - done.length)}`,
			);
		return done;
	}

	async function starSelected() {
		if (batchBusy) return;
		batchBusy = true;
		try {
			const value = !allStarred;
			const targets = selectedPeople
				.filter((person) => person.favorite !== value)
				.map((person) => person.profileId);
			const done = await setStars(targets, value);
			if (done.length === 0) return;
			lastBatch = { kind: value ? "star" : "unstar", ids: done };
			toast(
				value
					? `Estrella a ${people(done.length)}`
					: `Sin estrella: ${people(done.length)}`,
			);
		} finally {
			batchBusy = false;
		}
	}

	function crossSelected() {
		if (batchBusy) return;
		if (allCrossed) {
			const ids = selectedPeople.map((person) => person.profileId);
			for (const id of ids) swipeDecisions.uncross(id);
			lastBatch = { kind: "uncross", ids };
			toast(`Le sacaste la cruz a ${people(ids.length)}`);
			return;
		}
		const targets = selectedPeople.filter(
			(person) => !swipeDecisions.isNope(person.profileId),
		);
		// Crossing deletes their saved photos for good, so ask first.
		const saved = targets.reduce(
			(sum, person) =>
				sum + receivedArchive.archivedCount(person.conversationId),
			0,
		);
		if (saved > 0) crossConfirm = { people: targets.length, saved };
		else void crossNow();
	}

	async function crossNow() {
		crossConfirm = null;
		if (batchBusy) return;
		batchBusy = true;
		try {
			const targets = selectedPeople.filter(
				(person) => !swipeDecisions.isNope(person.profileId),
			);
			// A crossed person can't keep the star, like inside a chat.
			const starred = targets
				.filter((person) => person.favorite)
				.map((person) => person.profileId);
			const unstarred = await setStars(starred, false);
			const crossed: number[] = [];
			for (const person of targets) {
				if (person.favorite && !unstarred.includes(person.profileId))
					continue;
				void receivedArchive.forget(person.conversationId);
				swipeDecisions.cross(person.profileId);
				crossed.push(person.profileId);
			}
			if (crossed.length === 0) return;
			lastBatch = { kind: "cross", ids: crossed, unstarred };
			toast(`Cruzaste a ${people(crossed.length)}`);
		} finally {
			batchBusy = false;
		}
	}

	async function undoBatch() {
		const batch = lastBatch;
		if (batch === null || batchBusy) return;
		batchBusy = true;
		try {
			switch (batch.kind) {
				case "star":
					await setStars(batch.ids, false);
					break;
				case "unstar":
					await setStars(batch.ids, true);
					break;
				case "uncross":
					// Back under the cross; their saved photos are left alone.
					for (const id of batch.ids) swipeDecisions.cross(id);
					break;
				case "cross":
					for (const id of batch.ids) swipeDecisions.uncross(id);
					await setStars(batch.unstarred, true);
					break;
			}
			lastBatch = null;
			toast(`Deshecho en ${people(batch.ids.length)}`);
		} finally {
			batchBusy = false;
		}
	}

	function requestDelete(conversationIds: string[]) {
		deleteIds = conversationIds;
		deleteDialogOpen = true;
	}

	function confirmDelete() {
		exitSelection();
		leaveDeletedPages({
			pathnames: deleteIds.map((id) => `/chat/${id}`),
			parent: "/chat",
		});
		const known = new Set(
			conversations.entries.map((entry) => entry.data.conversationId),
		);
		const conversationIds = deleteIds.filter((id) => known.has(id));
		if (conversationIds.length === 0) return;
		void conversations.deleteConversations(conversationIds);
	}
</script>

{#if selecting}
	<ConversationsSelectionBar
		count={selection.size}
		{allPinned}
		{allMuted}
		{allStarred}
		{allCrossed}
		canUndo={lastBatch !== null}
		busy={batchBusy}
		onPin={pinSelected}
		onMute={muteSelected}
		onDelete={() => requestDelete(selection.values())}
		onStar={() => void starSelected()}
		onCross={crossSelected}
		onUndo={() => void undoBatch()}
		onClose={exitSelection}
	/>
{/if}
{#if crossConfirm}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
		role="dialog"
		aria-modal="true"
	>
		<div class="w-full max-w-sm rounded-2xl bg-popover p-4 text-sm">
			<p class="font-semibold">
				¿Cruzar a {people(crossConfirm.people)}?
			</p>
			<p class="mt-1 text-muted-foreground">
				Se borran las {crossConfirm.saved} fotos/videos que guardaste de esas
				personas. Eso no se puede deshacer.
			</p>
			<div class="mt-3 flex justify-end gap-2">
				<button
					type="button"
					class="rounded-full bg-secondary px-4 py-1.5"
					onclick={() => (crossConfirm = null)}
				>
					Cancelar
				</button>
				<button
					type="button"
					class="rounded-full bg-destructive px-4 py-1.5 text-white"
					onclick={() => void crossNow()}
				>
					Cruzar
				</button>
			</div>
		</div>
	</div>
{/if}
<DeleteConversationsDialog
	bind:open={deleteDialogOpen}
	count={deleteIds.length}
	onConfirm={confirmDelete}
/>

<div class="flex h-full w-full min-w-list-rail flex-col">
	<div class="relative flex min-h-0 flex-1 flex-col">
		{#if !conversations.loading && (conversations.entries.length > 0 || !conversations.error)}
			<DataRefreshControl
				container={covered ? null : container}
				updating={conversations.refreshing}
				position="top"
				onrefresh={() => void conversations.refresh()}
			/>
		{/if}
		<div
			bind:this={container}
			data-slot="conversations-scroller"
			class={[
				"flex min-h-0 flex-1 flex-col gap-1 overflow-auto overscroll-contain px-4",
				{
					"pt-header-clear-15": !selecting,
					"pt-[calc(var(--selection-bar-height)+var(--bar-content-gap))]":
						selecting,
				},
				className,
			]}
			onscroll={() => (conversations.scrollY = container?.scrollTop ?? 0)}
		>
			{#if conversations.loading}
				{#each Array(8)}
					<Skeleton class="h-24.5 w-full shrink-0" />
				{/each}
			{:else if conversations.error && conversations.entries.length === 0}
				<div class="flex flex-1">
					<ApiErrorDisplay
						error={conversations.error}
						onRetry={() => conversations.retry()}
						class="m-auto"
					/>
				</div>
			{:else}
				<div
					data-refresh-content
					class="min-h-overscrollable flex shrink-0 flex-col gap-1 pb-nav-clear"
				>
					{#if typedQuery.length >= 3}
						<section
							class="flex flex-col gap-1 pb-2"
							aria-label="En los mensajes"
						>
							<p class="px-1 text-xs text-muted-foreground">
								{#if messageHits.length > 0}
									En los mensajes ({messageHits.length})
								{:else}
									Ningún mensaje dice «{typedQuery}»
								{/if}
								{#if messageSearch.running}
									· leyendo chats {messageSearch.indexed}{messageSearch.total
										? ` de ${messageSearch.total}`
										: ""}…
								{/if}
							</p>
							{#each messageHits as hit, index (`${hit.conversationId}:${hit.at}:${index}`)}
								<a
									href="/chat/{hit.conversationId}"
									class="flex flex-col rounded-xl bg-input/30 px-3 py-2 hover:bg-input/50"
								>
									<span
										class="flex items-baseline justify-between gap-2"
									>
										<span
											class="truncate text-sm font-semibold"
											>{hit.name}</span
										>
										<span
											class="shrink-0 text-xs text-muted-foreground"
										>
											{hitDate(hit.at)}
										</span>
									</span>
									<span
										class="line-clamp-2 text-sm text-muted-foreground"
									>
										{hit.mine ? "Vos: " : ""}{hit.snippet}
									</span>
								</a>
							{/each}
						</section>
					{/if}
					{#each orderedEntries as conversation, i (conversation.data.conversationId)}
						{@const conversationId =
							conversation.data.conversationId}
						<LazyConversation
							{conversation}
							eager={i < EAGER_COUNT}
							queue={mountQueue}
							selection={selecting ? selection : null}
							onEnterSelection={mobile.current
								? () => enterSelection(conversationId)
								: undefined}
							onRequestDelete={() =>
								requestDelete([conversationId])}
						/>
					{/each}
					<ConversationsPagingTail
						paging={conversations.paging}
						hasMore={conversations.nextPage !== null}
						listEmpty={conversations.entries.length === 0}
						filtered={conversations.filters.filtered}
					/>
				</div>
			{/if}
		</div>
		<ScrollToTopButton {container} class="bottom-(--nav-clear)" />
		<ConversationsFilters
			filters={conversations.filters}
			{sortOrder}
			onSortChange={setSortOrder}
			onchange={(values) => conversations.setFilters(values)}
			{hideCrossed}
			onToggleCrossed={toggleHideCrossed}
			{searchQuery}
			onSearchChange={(value) => (searchQuery = value)}
			{extraFilters}
			bind:ageFilterOn
			bind:ageMin
			bind:ageMax
			inert={selecting}
			locked={filtersLocked}
		/>
	</div>
</div>
