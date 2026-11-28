<script lang="ts">
	// The sky-blue "N fotos" strip: how many photos/videos this person sent
	// you (saved here). Tapping it opens their Recibidos. Shows nothing when
	// they sent nothing.
	import { goto } from "$app/navigation";
	import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
	import ImageIcon from "phosphor-svelte/lib/ImageIcon";

	import { receivedArchive } from "$lib/received/archive.svelte";

	let {
		profileId,
		variant = "tile",
		class: className,
	}: {
		profileId: number;
		/** "tile": a thin band on a grid photo; "bar": full-width bar. */
		variant?: "tile" | "bar";
		class?: import("svelte/elements").ClassValue;
	} = $props();

	const sent = $derived(receivedArchive.sentByProfile(profileId));

	function open(event: Event) {
		if (!sent) return;
		event.preventDefault();
		event.stopPropagation();
		void goto(`/received/${sent.conversationId}`);
	}
</script>

{#if sent && sent.count > 0}
	{#if variant === "bar"}
		<a
			href="/received/{sent.conversationId}"
			class={[
				"flex h-11 w-full shrink-0 items-center gap-2 bg-sky-500/20 px-4 text-sm font-medium text-sky-700 active:bg-sky-500/35 dark:text-sky-300",
				className,
			]}
			onclick={open}
		>
			<ImageIcon weight="bold" class="size-5 shrink-0" />
			<span class="truncate">Fotos recibidas&nbsp;· {sent.count}</span>
			<CaretRightIcon weight="bold" class="ms-auto size-4 shrink-0" />
		</a>
	{:else}
		<span
			role="link"
			tabindex="0"
			aria-label="Ver las {sent.count} fotos y videos que te mandó"
			class={[
				"absolute inset-x-0 bottom-0 z-2 flex h-5 cursor-pointer items-center gap-1 bg-sky-500/90 px-1.5 text-2xs font-semibold text-white",
				className,
			]}
			onclick={open}
			onkeydown={(event) => {
				if (event.key === "Enter" || event.key === " ") open(event);
			}}
		>
			<ImageIcon weight="bold" class="size-3 shrink-0" />
			<span class="truncate">
				{sent.count}
				{sent.count === 1 ? "foto" : "fotos"}
			</span>
		</span>
	{/if}
{/if}
