<script lang="ts">
	// "Más filtros": switches that hide or pick people, in the grid and in the
	// chat list (each keeps its own choice). The whole row toggles, not only
	// the switch.
	import FunnelIcon from "phosphor-svelte/lib/FunnelIcon";

	import { Button } from "$lib/components/ui/button";
	import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
	import { Switch } from "$lib/components/ui/switch";
	import {
		EXTRA_FILTER_GROUPS,
		type ExtraFilter,
		type ExtraFiltersState,
	} from "$lib/grid/extra-filters.svelte";
	import { gridState } from "$lib/grid/grid-state.svelte";
	import { replyStatus } from "$lib/grid/reply-status.svelte";

	let {
		filters = gridState.extra,
		ontoggle = (name: ExtraFilter) => gridState.toggleExtraFilter(name),
		class: className = "",
	}: {
		filters?: ExtraFiltersState;
		ontoggle?: (name: ExtraFilter) => void;
		class?: string;
	} = $props();
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="secondary"
				class={[
					className,
					{
						"neon-glow bg-primary text-primary-foreground hover:bg-primary/90":
							filters.activeCount > 0,
					},
				]}
			>
				<FunnelIcon />
				Más filtros{#if filters.activeCount > 0}&nbsp;({filters.activeCount}){/if}
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="start" class="w-80 max-w-[92vw]">
		{#each EXTRA_FILTER_GROUPS as group, index (group.title)}
			{#if index > 0}<DropdownMenu.Separator />{/if}
			<DropdownMenu.Label class="flex flex-col gap-0.5">
				<span>{group.title}</span>
				<span class="text-xs font-normal text-muted-foreground">
					{group.note}
				</span>
			</DropdownMenu.Label>
			{#each group.options as option (option.name)}
				<DropdownMenu.Item
					closeOnSelect={false}
					onSelect={() => ontoggle(option.name)}
					role="switch"
					aria-checked={filters.on[option.name]}
					class="flex items-center justify-between gap-3 py-2.5 text-wrap"
				>
					<span class="min-w-0 flex-1">{option.label}</span>
					<Switch
						checked={filters.on[option.name]}
						tabindex={-1}
						aria-hidden="true"
						class="pointer-events-none"
					/>
				</DropdownMenu.Item>
			{/each}
		{/each}
		{#if filters.needsChats && replyStatus.scanning}
			<p class="px-2 py-1.5 text-xs text-muted-foreground">
				Revisando tus chats…
			</p>
		{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
