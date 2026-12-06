<script lang="ts">
	import { uniqueBy } from "$lib/util/unique-by";
	import ArrowClockwiseIcon from "phosphor-svelte/lib/ArrowClockwiseIcon";
	import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";
	import HeartIcon from "phosphor-svelte/lib/HeartIcon";
	import ImageIcon from "phosphor-svelte/lib/ImageIcon";
	import ImagesIcon from "phosphor-svelte/lib/ImagesIcon";
	import ImagesSquareIcon from "phosphor-svelte/lib/ImagesSquareIcon";
	import MagnifyingGlassIcon from "phosphor-svelte/lib/MagnifyingGlassIcon";
	import XIcon from "phosphor-svelte/lib/XIcon";
	import { tick, untrack } from "svelte";

	import BackLink from "$lib/components/navigation/BackLink.svelte";
	import ProfileMiniCard from "$lib/components/profile/ProfileMiniCard.svelte";
	import ProgressiveBlur from "$lib/components/shared/ProgressiveBlur.svelte";
	import { Button } from "$lib/components/ui/button";
	import { Skeleton } from "$lib/components/ui/skeleton";
	import { toast } from "svelte-sonner";

	import { swipeDecisions } from "$lib/grid/swipe-decisions.svelte";
	import { receivedArchive } from "$lib/received/archive.svelte";
	import { archiveFavoriteAlbums } from "$lib/received/favorite-albums";
	import { isWebServer } from "$lib/platform/os";
	import { longPressHandlers } from "$lib/util/long-press";
	import { observeIntersection } from "$lib/util/observe-intersection";
	import {
		headerClearStyle,
		topChrome,
	} from "$lib/util/screen-chrome.svelte";
	import { getReceivedPeople, normalize } from "./received-people.svelte";

	let { data }: import("./$types").PageProps = $props();

	const people = untrack(() => getReceivedPeople(data.ourProfileId));
	// Everyone the filters show. Their tiles stay built (just hidden) while
	// searching, so typing or clearing the search doesn't rebuild hundreds of
	// tiles: only the people matching the name get tiles of their own.
	const all = $derived(people.visibleUnsearched);
	const query = $derived(normalize(people.search.trim()));
	const shown = $derived(
		query === ""
			? all
			: all.filter((p) => normalize(p.name).includes(query)),
	);

	// Build the first screens of tiles right away and the rest a moment
	// later, a batch per frame, so Recibidos opens at once even with
	// hundreds of people (building them all in one go took over a second).
	let built = $state(36);
	const allBuilt = $derived(all.slice(0, built));
	$effect(() => {
		if (built >= all.length) return;
		const frame = requestAnimationFrame(() => (built += 72));
		return () => cancelAnimationFrame(frame);
	});

	// What's typed, applied a moment after the last key.
	let typed = $state(untrack(() => people.search));
	$effect(() => {
		const text = typed;
		if (text === untrack(() => people.search)) return;
		const timer = setTimeout(() => (people.search = text), 200);
		return () => clearTimeout(timer);
	});
	function clearSearch() {
		typed = "";
		people.search = "";
	}

	// Opening Recibidos also copies what favorites shared in their albums.
	$effect(() => {
		void archiveFavoriteAlbums(untrack(() => data.ourProfileId));
	});

	// Remember the chosen sort/filters whenever they change.
	$effect(() => people.savePrefs());

	let searchOpen = $state(untrack(() => people.search !== ""));
	let searchInput = $state<HTMLInputElement | null>(null);

	async function toggleSearch() {
		if (searchOpen) {
			searchOpen = false;
			clearSearch();
			return;
		}
		searchOpen = true;
		await tick();
		searchInput?.focus();
	}

	// For people with no profile photo (blocked, or none set), show their first
	// locally-saved received photo as the tile instead of the grey placeholder.
	let fallbackPhotos = $state<Record<string, string>>({});
	$effect(() => {
		const needing = all.filter(
			(person) =>
				person.mediaHash === null &&
				receivedArchive
					.entriesFor(person.conversationId)
					.some((entry) => entry.kind === "image"),
		);
		untrack(() => {
			for (const person of needing) {
				if (fallbackPhotos[person.conversationId]) continue;
				const entry = receivedArchive
					.entriesFor(person.conversationId)
					.find((item) => item.kind === "image");
				if (!entry) continue;
				void receivedArchive.objectUrl(entry.id).then((url) => {
					if (url && !fallbackPhotos[person.conversationId])
						fallbackPhotos = {
							...fallbackPhotos,
							[person.conversationId]: url,
						};
				});
			}
		});
	});

	// Holding a tile: cross that person out (also when they blocked you and
	// their page can't load), or only drop what was saved of them.
	type Person = (typeof all)[number];
	const here = isWebServer() ? "Home Assistant" : "este celular";
	let menuFor = $state<Person | null>(null);
	let confirming = $state<"cross" | "delete" | null>(null);
	let busy = $state(false);
	const menuSaved = $derived(
		menuFor ? receivedArchive.archivedCount(menuFor.conversationId) : 0,
	);

	function openMenu(person: Person) {
		confirming = null;
		menuFor = person;
	}

	function closeMenu() {
		if (busy) return;
		menuFor = null;
		confirming = null;
	}

	async function crossFromMenu() {
		const person = menuFor;
		if (!person || busy) return;
		busy = true;
		try {
			// Same as the cross on their page: nothing of theirs is kept here.
			await receivedArchive.forget(person.conversationId);
			swipeDecisions.cross(person.profileId);
			toast(`Cruzaste a ${person.name || "este perfil"}`);
		} finally {
			busy = false;
			menuFor = null;
			confirming = null;
		}
	}

	async function deleteFromMenu() {
		const person = menuFor;
		if (!person || busy) return;
		busy = true;
		try {
			const count = receivedArchive.archivedCount(person.conversationId);
			await receivedArchive.forget(person.conversationId);
			toast(`Borrados ${count} archivos de ${person.name || "este perfil"}`);
		} finally {
			busy = false;
			menuFor = null;
			confirming = null;
		}
	}

	// Keep the scroll position when entering a profile and coming back, so the
	// grid doesn't jump to the top. SvelteKit stores this with the history
	// entry and calls restore() on back-navigation. The scroll lives in the
	// inner .pull-scroller (overflow-auto), not the window.
	let scrollerEl = $state<HTMLElement | null>(null);
	export const snapshot = {
		capture: () => scrollerEl?.scrollTop ?? 0,
		restore: (top: number) => {
			const el = scrollerEl;
			if (!el) return;
			// Coming back: build every tile now, so the old spot exists.
			built = Number.MAX_SAFE_INTEGER;
			// Wait a frame so the (cached) list has laid out, or the assigned
			// scrollTop would clamp to 0 against a not-yet-tall container.
			requestAnimationFrame(() => {
				el.scrollTop = top;
			});
		},
	};
</script>

<ProgressiveBlur
	direction="topToBottom"
	tag="nav"
	aria-label="Recibidos"
	data-fixed-header
	class="fixed top-0 left-0 z-10 w-full px-4 pt-fixed-header pb-2"
	bgClass="bg-linear-to-b from-background to-transparent"
	contentClass="flex flex-col gap-2 w-full max-w-120 lg:max-w-400 mx-auto"
	{@attach topChrome}
>
	<div class="flex h-10 items-center gap-2">
		<BackLink
			href="/chat"
			label="Volver a chats"
			class="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-input/30"
		>
			<ArrowLeftIcon class="size-5" />
		</BackLink>
		<ImagesIcon weight="fill" class="size-5 text-accent" />
		<h1 class="text-base font-semibold">Recibidos</h1>
		{#if people.scanning}
			<span
				class="size-4 animate-spin rounded-full border-2 border-muted-foreground/40 border-t-accent"
				title="Buscando quién te envió contenido"
			></span>
		{/if}
		<button
			type="button"
			aria-label={searchOpen ? "Cerrar búsqueda" : "Buscar persona"}
			aria-pressed={searchOpen}
			class={[
				"ms-auto flex size-8 items-center justify-center rounded-full hover:bg-input/30",
				{ "bg-primary text-primary-foreground": searchOpen },
			]}
			onclick={() => void toggleSearch()}
		>
			<MagnifyingGlassIcon weight="bold" class="size-4" />
		</button>
		<button
			type="button"
			aria-label="Buscar gente nueva"
			title="Buscar gente nueva (no borra la lista)"
			disabled={people.scanning}
			class="flex size-8 items-center justify-center rounded-full hover:bg-input/30 disabled:opacity-40"
			onclick={() => people.refresh()}
		>
			<ArrowClockwiseIcon class="size-4" />
		</button>
	</div>
	{#if searchOpen}
		<div class="relative">
			<input
				bind:this={searchInput}
				bind:value={typed}
				type="search"
				placeholder="Buscar por nombre…"
				autocomplete="off"
				class="w-full rounded-full border bg-background py-1.5 ps-3 pe-9 text-base"
			/>
			{#if typed !== ""}
				<button
					type="button"
					aria-label="Borrar búsqueda"
					class="absolute inset-y-0 right-1 flex w-8 items-center justify-center text-muted-foreground"
					onclick={() => {
						clearSearch();
						searchInput?.focus();
					}}
				>
					<XIcon weight="bold" class="size-4" />
				</button>
			{/if}
		</div>
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		<div class="inline-flex overflow-hidden rounded-full border">
			<button
				type="button"
				class={[
					"px-3 py-1 text-xs font-medium transition-colors",
					{
						"bg-primary text-primary-foreground":
							people.sort === "recent",
						"text-muted-foreground": people.sort !== "recent",
					},
				]}
				onclick={() => (people.sort = "recent")}
			>
				Reciente
			</button>
			<button
				type="button"
				class={[
					"px-3 py-1 text-xs font-medium transition-colors",
					{
						"bg-primary text-primary-foreground":
							people.sort === "distance",
						"text-muted-foreground": people.sort !== "distance",
					},
				]}
				onclick={() => (people.sort = "distance")}
			>
				Cercano
			</button>
		</div>
		<Button
			variant="secondary"
			size="sm"
			aria-pressed={people.favoritesOnly}
			class={{
				"bg-primary text-primary-foreground hover:bg-primary/90":
					people.favoritesOnly,
			}}
			onclick={() => (people.favoritesOnly = !people.favoritesOnly)}
		>
			<HeartIcon weight="fill" class="size-3.5" /> Favoritos
		</Button>
		<Button
			variant="secondary"
			size="sm"
			aria-pressed={people.onlineOnly}
			class={{
				"bg-primary text-primary-foreground hover:bg-primary/90":
					people.onlineOnly,
			}}
			onclick={() => (people.onlineOnly = !people.onlineOnly)}
		>
			<span
				class={[
					"size-2.5 rounded-full",
					{
						"bg-green-400": !people.onlineOnly,
						"bg-current": people.onlineOnly,
					},
				]}
			></span>
			Online
		</Button>
		<Button
			variant="secondary"
			size="sm"
			aria-pressed={people.ageFilterOn}
			class={{
				"bg-primary text-primary-foreground hover:bg-primary/90":
					people.ageFilterOn,
			}}
			onclick={() => (people.ageFilterOn = !people.ageFilterOn)}
		>
			Edad
		</Button>
		<Button
			variant="secondary"
			size="sm"
			aria-pressed={people.inApiOnly}
			title="Solo quienes tienen un álbum guardado en Grindr"
			class={{
				"bg-primary text-primary-foreground hover:bg-primary/90":
					people.inApiOnly,
			}}
			onclick={() => (people.inApiOnly = !people.inApiOnly)}
		>
			<span
				class="size-2.5 rounded-full bg-[radial-gradient(circle_at_35%_35%,#fffbe6,#fde047_40%,#eab308)] shadow-[0_0_5px_2px_rgba(253,224,71,0.95),0_0_14px_6px_rgba(250,204,21,0.5)]"
			></span>
			En Grindr
		</Button>
		<Button variant="secondary" size="sm" href="/received/albums">
			<ImagesSquareIcon weight="fill" class="size-3.5" /> Álbumes
		</Button>
		{#if people.ageFilterOn}
			<div class="flex items-center gap-1 text-xs">
				<input
					type="number"
					min="18"
					max="99"
					bind:value={people.ageMin}
					class="w-14 rounded-md border bg-background px-2 py-1 text-center"
				/>
				<span>–</span>
				<input
					type="number"
					min="18"
					max="99"
					bind:value={people.ageMax}
					class="w-14 rounded-md border bg-background px-2 py-1 text-center"
				/>
			</div>
		{/if}
	</div>
</ProgressiveBlur>

<main class="screen-nav-host">
	<div class="pull-scroller" bind:this={scrollerEl}>
		<div
			class="@container/photo-grid mx-auto min-h-overscrollable mt-14 flex w-full max-w-120 flex-col gap-3 px-4 pt-header-clear-16 pb-nav-clear lg:max-w-400"
			style={headerClearStyle()}
		>
			{#if people.scanning && shown.length === 0}
				<div class="photo-grid">
					{#each Array(12)}
						<Skeleton class="aspect-square rounded-none" />
					{/each}
				</div>
			{:else if people.error && shown.length === 0}
				<p class="py-8 text-center text-sm text-muted-foreground">
					No se pudo cargar. <button
						class="underline"
						onclick={() => void people.scanMore()}
						>Reintentar</button
					>
				</p>
			{:else if shown.length === 0}
				<p class="py-8 text-center text-sm text-muted-foreground">
					{people.ageFilterOn ||
					people.favoritesOnly ||
					people.onlineOnly ||
					people.inApiOnly ||
					people.search.trim() !== ""
						? "Nadie coincide con la búsqueda o el filtro."
						: "Todavía nadie te envió fotos, videos ni álbumes."}
				</p>
			{:else if query !== ""}
				<div class="photo-grid">
					{#each uniqueBy(shown, (p) => p.conversationId) as person (person.conversationId)}
						{@render tile(person)}
					{/each}
				</div>
			{/if}
			{#if all.length > 0}
				<div class={["photo-grid", { hidden: query !== "" }]}>
					{#each uniqueBy(allBuilt, (p) => p.conversationId) as person (person.conversationId)}
						{@render tile(person)}
					{/each}
				</div>
				{#if people.hasMore && query === "" && built >= all.length}
					<div
						class="h-0"
						use:observeIntersection={{
							handle: () => void people.scanMore(),
							rootMargin: "600px",
						}}
					></div>
				{/if}
			{/if}
		</div>
	</div>
</main>

{#if menuFor}
	{@const person = menuFor}
	<div
		class="fixed inset-0 z-50 flex items-end justify-center bg-black/60"
		role="presentation"
		onclick={(event) => {
			if (event.target === event.currentTarget) closeMenu();
		}}
	>
		<div
			class="mb-[max(env(safe-area-inset-bottom),1rem)] flex w-full max-w-120 flex-col gap-2 rounded-2xl bg-popover p-4"
			role="dialog"
			aria-modal="true"
			aria-label="Opciones de {person.name || 'este perfil'}"
		>
			<p class="text-sm font-semibold">{person.name || "Este perfil"}</p>
			<p class="text-xs text-muted-foreground">
				{menuSaved > 0
					? `${menuSaved} archivos guardados en ${here}.`
					: `No hay nada guardado de esta persona en ${here}.`}
			</p>
			{#if confirming === null}
				<button
					type="button"
					class="rounded-full bg-destructive px-4 py-2.5 text-sm font-semibold text-white"
					onclick={() =>
						menuSaved > 0 ? (confirming = "cross") : void crossFromMenu()}
				>
					Cruzar{menuSaved > 0 ? " y borrar lo guardado" : ""}
				</button>
				{#if menuSaved > 0}
					<button
						type="button"
						class="rounded-full bg-secondary px-4 py-2.5 text-sm font-medium"
						onclick={() => (confirming = "delete")}
					>
						Solo borrar lo guardado (sin cruzar)
					</button>
				{/if}
			{:else}
				<p class="rounded-xl bg-destructive/15 p-2.5 text-xs font-medium">
					{confirming === "cross"
						? `Cruzarla borra sus ${menuSaved} archivos de ${here}. `
						: `Se borran sus ${menuSaved} archivos de ${here}. `}
					{isWebServer()
						? "La copia en Medios › Martins Grindr no se toca."
						: "La copia de Home Assistant y la de la galería no se tocan."}
				</p>
				<button
					type="button"
					disabled={busy}
					class="rounded-full bg-destructive px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
					onclick={() =>
						void (confirming === "cross" ? crossFromMenu() : deleteFromMenu())}
				>
					{busy
						? "Borrando…"
						: confirming === "cross"
							? "Cruzar y borrar"
							: "Borrar"}
				</button>
			{/if}
			<button
				type="button"
				disabled={busy}
				class="rounded-full px-4 py-2 text-sm text-muted-foreground"
				onclick={closeMenu}
			>
				Cancelar
			</button>
		</div>
	</div>
{/if}

{#snippet tile(person: (typeof all)[number])}
	{@const saved = receivedArchive.archivedCount(person.conversationId)}
	<div
		class="contents [-webkit-touch-callout:none] **:[-webkit-touch-callout:none]"
		{...longPressHandlers(() => openMenu(person))}
	>
	<ProfileMiniCard
		mediaHash={person.mediaHash}
		imageSrc={fallbackPhotos[person.conversationId] ?? null}
		displayName={person.name}
		age={people.ages[person.profileId] ?? null}
		distance={people.distanceOf(person)}
		isFavorite={person.favorite}
		href="/received/{person.conversationId}"
	>
		{#snippet overlay()}
			{#if saved > 0}
				<div
					class="absolute right-1.5 bottom-1.5 z-1 flex items-center gap-0.5 rounded-full bg-black/75 px-1.5 py-0.5 text-2xs font-semibold text-white"
					title="{saved} guardados"
				>
					<ImagesIcon weight="bold" class="size-3" />
					{saved}
				</div>
			{/if}
			{#if person.albumInApi}
				<!-- Its own corner spot, clear of the name
									pill, the distance and the favorite star. -->
				<span
					class="absolute top-7 right-2 z-2 size-2.5 animate-pulse rounded-full bg-[radial-gradient(circle_at_35%_35%,#fffbe6,#fde047_40%,#eab308)] shadow-[0_0_5px_2px_rgba(253,224,71,0.95),0_0_14px_6px_rgba(250,204,21,0.5)]"
					title="Tiene un álbum guardado en Grindr"
				></span>
			{/if}
			{#if person.hasAlbum || person.hasDirect}
				<div
					class="absolute bottom-1.5 left-1.5 z-1 flex items-center gap-1"
				>
					{#if person.hasAlbum}
						<span
							class="flex size-5 items-center justify-center rounded-full bg-black/70 text-white"
							title="Te mandó un álbum"
						>
							<ImagesSquareIcon weight="fill" class="size-3" />
						</span>
					{/if}
					{#if person.hasDirect}
						<span
							class="flex size-5 items-center justify-center rounded-full bg-black/70 text-white"
							title="Te mandó fotos/videos"
						>
							<ImageIcon weight="fill" class="size-3" />
						</span>
					{/if}
				</div>
			{/if}
		{/snippet}
	</ProfileMiniCard>
	</div>
{/snippet}
