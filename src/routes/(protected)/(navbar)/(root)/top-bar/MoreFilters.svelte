<script lang="ts">
	// "Más filtros": switches that hide people from the main grid. Each device
	// keeps its own choice.
	import FunnelIcon from "phosphor-svelte/lib/FunnelIcon";

	import { Button } from "$lib/components/ui/button";
	import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
	import { gridState } from "$lib/grid/grid-state.svelte";
	import { replyStatus } from "$lib/grid/reply-status.svelte";

	const options = [
		{
			name: "hideSenders",
			label: "Ocultar a los que ya me mandaron fotos",
		},
		{
			name: "hideUnanswered",
			label: "Ocultar a los que les hablé y nunca me contestaron",
		},
		{
			name: "hideUnansweredAlbum",
			label:
				"Ocultar a los que les hablé, les mandé álbum y nunca me contestaron",
		},
		{
			name: "onlyUnansweredNoAlbum",
			label:
				"Mostrar solo a los que les hablé o les mandé fotos, sin álbum, y nunca me contestaron",
		},
	] as const;

	const needsChats = $derived(
		gridState.hideUnanswered ||
			gridState.hideUnansweredAlbum ||
			gridState.onlyUnansweredNoAlbum,
	);

	const activeCount = $derived(
		options.filter((option) => gridState[option.name]).length,
	);
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="secondary"
				class={{
					"neon-glow bg-primary text-primary-foreground hover:bg-primary/90":
						activeCount > 0,
				}}
			>
				<FunnelIcon />
				Más filtros{#if activeCount > 0}&nbsp;({activeCount}){/if}
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="start" class="max-w-80">
		{#each options as option (option.name)}
			<DropdownMenu.CheckboxItem
				checked={gridState[option.name]}
				closeOnSelect={false}
				onCheckedChange={() => gridState.toggleExtraFilter(option.name)}
				class="text-wrap"
			>
				{option.label}
			</DropdownMenu.CheckboxItem>
		{/each}
		{#if needsChats && replyStatus.scanning}
			<p class="px-2 py-1.5 text-xs text-muted-foreground">
				Revisando tus chats…
			</p>
		{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
