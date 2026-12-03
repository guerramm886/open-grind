<script lang="ts">
	// "Guardar todas sus fotos": keep every photo this person shows now, and
	// the ones they add later, even without a chat or anything they sent.
	// Only crossing them out deletes them.
	import CheckIcon from "phosphor-svelte/lib/CheckIcon";
	import DownloadSimpleIcon from "phosphor-svelte/lib/DownloadSimpleIcon";

	import { swipeDecisions } from "$lib/grid/swipe-decisions.svelte";
	import { conversationIdWith } from "$lib/received/favorite-albums";
	import {
		getReceivedPeople,
		profilePhotosKept,
	} from "../../received/received-people.svelte";

	let {
		ourProfileId,
		profileId,
		name,
		photoCount,
	}: {
		ourProfileId: number;
		profileId: number;
		name: string | null;
		photoCount: number;
	} = $props();

	const conversationId = $derived(
		conversationIdWith({ ourProfileId, profileId }),
	);
	let status = $state<"idle" | "saving" | "done" | "failed">("idle");
	let kept = $state(false);

	$effect(() => {
		const id = conversationId;
		kept = profilePhotosKept(ourProfileId, id);
		status = "idle";
	});

	async function keep() {
		if (status === "saving") return;
		status = "saving";
		try {
			await getReceivedPeople(ourProfileId).keepProfileNow({
				conversationId,
				profileId,
				name,
			});
			kept = true;
			status = "done";
		} catch (error) {
			console.error("[profile] save photos failed", error);
			status = "failed";
		}
	}
</script>

{#if photoCount > 0 && !swipeDecisions.isNope(profileId)}
	<div class="flex items-center gap-2 px-4 pt-2">
		<button
			type="button"
			disabled={status === "saving"}
			class="flex items-center gap-1.5 rounded-full bg-secondary px-3 py-1.5 text-sm font-semibold transition active:scale-95 disabled:opacity-60"
			onclick={() => void keep()}
		>
			{#if status === "saving"}
				<span
					class="size-4 animate-spin rounded-full border-2 border-current/30 border-t-current"
				></span>
				Guardando…
			{:else if kept}
				<CheckIcon weight="bold" class="size-4 text-primary" />
				Sus fotos se guardan
			{:else}
				<DownloadSimpleIcon weight="bold" class="size-4" />
				Guardar todas sus fotos
			{/if}
		</button>
		<span class="text-2xs text-muted-foreground">
			{#if status === "failed"}
				Algunas no se pudieron guardar; tocá de nuevo.
			{:else if status === "done"}
				Listo: también se guardan las que agregue.
			{:else if kept}
				Tocá para revisar si hay nuevas.
			{/if}
		</span>
	</div>
{/if}
