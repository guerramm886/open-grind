<script lang="ts">
	import ImagesIcon from "phosphor-svelte/lib/ImagesIcon";
	import StarIcon from "phosphor-svelte/lib/StarIcon";

	import QuickFilterButton from "$lib/components/filters/QuickFilterButton.svelte";
	import ProgressiveBlur from "$lib/components/shared/ProgressiveBlur.svelte";
	import { buttonVariants } from "$lib/components/ui/button";
	import * as ToggleGroup from "$lib/components/ui/toggle-group";
	import { topChrome } from "$lib/util/screen-chrome.svelte";
	import type { ConversationFilters } from "$lib/chat/conversation-filters.svelte";
	import type { ConversationFilterValues } from "$lib/model/messaging/conversation-filters";
	import type { ExtraFiltersState } from "$lib/grid/extra-filters.svelte";
	import MoreFilters from "../../(navbar)/(root)/top-bar/MoreFilters.svelte";
	import DistanceQuickFilter from "./DistanceQuickFilter.svelte";
	import PositionQuickFilter from "./PositionQuickFilter.svelte";

	let {
		filters,
		onchange,
		inert = false,
		locked = false,
		sortOrder = "recent",
		onSortChange = () => {},
		hideCrossed = false,
		onToggleCrossed = () => {},
		searchQuery = "",
		onSearchChange = () => {},
		extraFilters,
		ageFilterOn = $bindable(false),
		ageMin = $bindable(18),
		ageMax = $bindable(99),
	}: {
		extraFilters: ExtraFiltersState;
		ageFilterOn?: boolean;
		ageMin?: number;
		ageMax?: number;
		filters: ConversationFilters;
		onchange: (values: Partial<ConversationFilterValues>) => void;
		inert?: boolean;
		locked?: boolean;
		sortOrder?: "recent" | "distance";
		onSortChange?: (value: string) => void;
		hideCrossed?: boolean;
		onToggleCrossed?: () => void;
		searchQuery?: string;
		onSearchChange?: (value: string) => void;
	} = $props();

	const LABELLED_TOGGLES = [
		{ key: "unread", label: "No leídos" },
		{ key: "online", label: "Online" },
		{ key: "rightNow", label: "Right Now" },
	] as const;

	const values = $derived(filters.value);

	let open = $state({ distance: false, position: false });
</script>

<ProgressiveBlur
	direction="topToBottom"
	data-fixed-header
	class="absolute inset-x-0 top-0 z-10"
	bgClass="bg-linear-to-b from-background to-transparent"
	contentClass="scrollbar-thin flex gap-0.5 overflow-x-auto px-4 pt-4 pb-2"
	contentScrollIntent="x"
	{inert}
	{@attach !inert && topChrome}
>
	<div class="contents" inert={locked}>
		<a
			href="/received"
			class="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-secondary px-3 text-sm font-medium hover:bg-input/30"
		>
			<ImagesIcon weight="fill" class="size-4 text-accent" />
			Recibidos
		</a>
		<input
			type="search"
			aria-label="Buscar chats"
			placeholder="Buscar nombre o palabra de un chat…"
			value={searchQuery}
			oninput={(event) => onSearchChange(event.currentTarget.value)}
			class="h-9 w-32 shrink-0 rounded-full bg-secondary px-3 text-sm"
		/>
		<select
			aria-label="Ordenar chats"
			value={sortOrder}
			onchange={(event) => onSortChange(event.currentTarget.value)}
			class="h-9 rounded-full bg-secondary px-3 text-sm"
		>
			<option value="recent">Más recientes</option>
			<option value="distance">Más cercanos</option>
		</select>
		<ToggleGroup.Root
			type="multiple"
			variant="default"
			size="sm"
			class="h-9"
			bind:value={
				() => (values.favorites ? ["favorites"] : []),
				(active: string[]) =>
					onchange({ favorites: active.includes("favorites") })
			}
		>
			<ToggleGroup.Item
				value="favorites"
				aria-label="Solo favoritos"
				class={buttonVariants({ variant: "secondary" })}
			>
				<StarIcon weight={values.favorites ? "fill" : "bold"} />
			</ToggleGroup.Item>
		</ToggleGroup.Root>
		<ToggleGroup.Root
			type="multiple"
			variant="default"
			size="sm"
			class="h-9"
			bind:value={
				() =>
					LABELLED_TOGGLES.filter(({ key }) => values[key]).map(
						({ key }) => key,
					),
				(active: string[]) =>
					onchange({
						unread: active.includes("unread"),
						online: active.includes("online"),
						rightNow: active.includes("rightNow"),
					})
			}
		>
			{#each LABELLED_TOGGLES as { key, label } (key)}
				<ToggleGroup.Item
					value={key}
					class={buttonVariants({ variant: "secondary" })}
				>
					{label}
				</ToggleGroup.Item>
			{/each}
		</ToggleGroup.Root>
		<QuickFilterButton
			active={values.distanceMetres !== null}
			onclick={() => (open.distance = true)}
		>
			Distancia
		</QuickFilterButton>
		<QuickFilterButton
			active={values.positions.length > 0}
			onclick={() => (open.position = true)}
		>
			Posición
		</QuickFilterButton>
		<QuickFilterButton active={hideCrossed} onclick={onToggleCrossed}>
			Ocultar cruzados
		</QuickFilterButton>
		<MoreFilters
			filters={extraFilters}
			ontoggle={(name) => extraFilters.toggle(name)}
			class="h-9 shrink-0 rounded-full"
		/>
		<QuickFilterButton
			active={ageFilterOn}
			onclick={() => (ageFilterOn = !ageFilterOn)}
		>
			Edad
		</QuickFilterButton>
		{#if ageFilterOn}
			<div class="flex shrink-0 items-center gap-1 text-xs">
				<input
					type="number"
					min="18"
					max="99"
					aria-label="Edad mínima"
					bind:value={ageMin}
					class="h-9 w-14 rounded-full bg-secondary px-2 text-center"
				/>
				<span>–</span>
				<input
					type="number"
					min="18"
					max="99"
					aria-label="Edad máxima"
					bind:value={ageMax}
					class="h-9 w-14 rounded-full bg-secondary px-2 text-center"
				/>
			</div>
		{/if}
	</div>
</ProgressiveBlur>

<DistanceQuickFilter
	bind:open={open.distance}
	distanceMetres={values.distanceMetres}
	onapply={(distanceMetres) => onchange({ distanceMetres })}
/>
<PositionQuickFilter
	bind:open={open.position}
	positions={values.positions}
	onapply={(positions) => onchange({ positions })}
/>
