<script lang="ts">
	// "Más filtros": switches that hide or pick people in the main grid. Each
	// device keeps its own choice. The whole row toggles, not only the switch.
	import FunnelIcon from "phosphor-svelte/lib/FunnelIcon";

	import { Button } from "$lib/components/ui/button";
	import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
	import { Switch } from "$lib/components/ui/switch";
	import { type ExtraFilter, gridState } from "$lib/grid/grid-state.svelte";
	import { replyStatus } from "$lib/grid/reply-status.svelte";

	const groups: {
		title: string;
		note: string;
		options: { name: ExtraFilter; label: string }[];
	}[] = [
		{
			title: "Ocultar",
			note: "Se pueden prender varios a la vez.",
			options: [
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
			],
		},
		{
			title: "Mostrar solo",
			note: "Al prender uno se apagan todos los demás.",
			options: [
				{
					name: "onlyUnansweredNoAlbum",
					label:
						"Mostrar solo a los que les hablé o les mandé fotos, sin álbum, y nunca me contestaron",
				},
				{
					name: "onlyPhotosAlbum",
					label:
						"Mostrar solo a los que les hablé, me mandaron fotos y les mostré mi álbum",
				},
			],
		},
	];

	const allOptions = groups.flatMap((group) => group.options);
	const activeCount = $derived(
		allOptions.filter((option) => gridState[option.name]).length,
	);
	const needsChats = $derived(
		gridState.hideUnanswered ||
			gridState.hideUnansweredAlbum ||
			gridState.onlyUnansweredNoAlbum ||
			gridState.onlyPhotosAlbum,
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
	<DropdownMenu.Content align="start" class="w-80 max-w-[92vw]">
		{#each groups as group, index (group.title)}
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
					onSelect={() => gridState.toggleExtraFilter(option.name)}
					role="switch"
					aria-checked={gridState[option.name]}
					class="flex items-center justify-between gap-3 py-2.5 text-wrap"
				>
					<span class="min-w-0 flex-1">{option.label}</span>
					<Switch
						checked={gridState[option.name]}
						tabindex={-1}
						aria-hidden="true"
						class="pointer-events-none"
					/>
				</DropdownMenu.Item>
			{/each}
		{/each}
		{#if needsChats && replyStatus.scanning}
			<p class="px-2 py-1.5 text-xs text-muted-foreground">
				Revisando tus chats…
			</p>
		{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
