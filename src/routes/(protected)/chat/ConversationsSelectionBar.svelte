<script lang="ts">
	import ArrowCounterClockwiseIcon from "phosphor-svelte/lib/ArrowCounterClockwiseIcon";
	import BellIcon from "phosphor-svelte/lib/BellIcon";
	import BellSimpleSlashIcon from "phosphor-svelte/lib/BellSimpleSlashIcon";
	import DotsThreeVerticalIcon from "phosphor-svelte/lib/DotsThreeVerticalIcon";
	import PushPinIcon from "phosphor-svelte/lib/PushPinIcon";
	import PushPinSlashIcon from "phosphor-svelte/lib/PushPinSlashIcon";
	import StarIcon from "phosphor-svelte/lib/StarIcon";
	import TrashIcon from "phosphor-svelte/lib/TrashIcon";
	import XIcon from "phosphor-svelte/lib/XIcon";

	import ProgressiveBlur from "$lib/components/shared/ProgressiveBlur.svelte";
	import { Button } from "$lib/components/ui/button";
	import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
	import { below } from "$lib/util/breakpoints.svelte";
	import { topChrome } from "$lib/util/screen-chrome.svelte";

	let {
		count,
		allPinned,
		allMuted,
		allStarred,
		allCrossed,
		canUndo,
		busy,
		onPin,
		onMute,
		onDelete,
		onStar,
		onCross,
		onUndo,
		onClose,
	}: {
		count: number;
		allPinned: boolean;
		allMuted: boolean;
		allStarred: boolean;
		allCrossed: boolean;
		canUndo: boolean;
		busy: boolean;
		onPin: () => void;
		onMute: () => void;
		onDelete: () => void;
		onStar: () => void;
		onCross: () => void;
		onUndo: () => void;
		onClose: () => void;
	} = $props();

	const collapsed = below("selection-bar-collapse");

	const actions = $derived([
		{
			key: "pin" as const,
			label: allPinned ? "Desfijar seleccionados" : "Fijar seleccionados",
			icon: allPinned ? PushPinSlashIcon : PushPinIcon,
			weight: "fill" as const,
			destructive: false,
			onSelect: onPin,
		},
		{
			key: "mute" as const,
			label: allMuted ? "Activar sonido" : "Silenciar seleccionados",
			icon: allMuted ? BellIcon : BellSimpleSlashIcon,
			weight: "fill" as const,
			destructive: false,
			onSelect: onMute,
		},
		{
			key: "delete" as const,
			label: "Borrar seleccionados",
			icon: TrashIcon,
			weight: undefined,
			destructive: true,
			onSelect: onDelete,
		},
	]);
</script>

<ProgressiveBlur
	direction="topToBottom"
	class="fixed top-0 left-0 z-20 h-[calc(var(--selection-bar-height)+var(--safe-area-top))] w-full"
	bgClass="bg-linear-to-b from-background to-transparent"
	contentClass="flex h-full items-center gap-1.5 px-3 pt-(--safe-area-top) max-selection-bar-compact:gap-1 max-selection-bar-compact:px-2"
	tag="nav"
	aria-label="Selección"
	{@attach topChrome}
>
	<Button
		size="icon-lg"
		variant="ghost"
		class="max-selection-bar-compact:size-9"
		aria-label="Salir de la selección"
		onclick={onClose}
	>
		<XIcon class="size-6 max-selection-bar-compact:size-5" />
	</Button>
	<span class="min-w-0 flex-1 truncate text-lg font-medium">
		{count}
	</span>
	<!-- Star, undo and cross for everyone selected, like inside a chat. -->
	<div class="flex shrink-0 items-center gap-1">
		<button
			type="button"
			aria-label={allStarred
				? "Quitar la estrella a los seleccionados"
				: "Poner estrella a los seleccionados"}
			disabled={busy}
			class={[
				"flex size-10 items-center justify-center rounded-full transition active:scale-90 disabled:opacity-50",
				allStarred
					? "bg-primary text-primary-foreground"
					: "border border-primary/70 text-primary",
			]}
			onclick={onStar}
		>
			<StarIcon weight={allStarred ? "fill" : "bold"} class="size-5" />
		</button>
		<button
			type="button"
			aria-label="Deshacer lo último en los seleccionados"
			disabled={busy || !canUndo}
			class="flex size-9 items-center justify-center rounded-full text-secondary-foreground transition active:scale-90 disabled:opacity-40"
			onclick={onUndo}
		>
			<ArrowCounterClockwiseIcon weight="bold" class="size-5" />
		</button>
		<button
			type="button"
			aria-label={allCrossed
				? "Sacar la cruz a los seleccionados"
				: "Cruzar a los seleccionados"}
			disabled={busy}
			class={[
				"flex size-10 items-center justify-center rounded-full border border-destructive/70 transition active:scale-90 disabled:opacity-50",
				allCrossed ? "bg-destructive text-white" : "text-destructive",
			]}
			onclick={onCross}
		>
			<XIcon weight={allCrossed ? "fill" : "bold"} class="size-5" />
		</button>
	</div>
	{#if collapsed.current}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props: { class: className, ...props } })}
					<Button
						size="icon-lg"
						variant="secondary"
						class={[
							className,
							"size-12 max-selection-bar-compact:size-10",
						]}
						aria-label="Más acciones"
						{...props}
					>
						<DotsThreeVerticalIcon
							class="size-6 max-selection-bar-compact:size-5"
						/>
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end">
				{#each actions as action (action.key)}
					{@const Icon = action.icon}
					<DropdownMenu.Item
						variant={action.destructive ? "destructive" : "default"}
						onSelect={action.onSelect}
					>
						<Icon weight={action.weight} class="size-5" />
						{action.label}
					</DropdownMenu.Item>
				{/each}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	{:else}
		{#each actions as action (action.key)}
			{@const Icon = action.icon}
			<Button
				size="icon-lg"
				variant="secondary"
				class={[
					"size-12 max-selection-bar-compact:size-10",
					{ "text-destructive": action.destructive },
				]}
				aria-label={action.label}
				onclick={action.onSelect}
			>
				<Icon
					weight={action.weight}
					class="size-6 max-selection-bar-compact:size-5"
				/>
			</Button>
		{/each}
	{/if}
</ProgressiveBlur>
