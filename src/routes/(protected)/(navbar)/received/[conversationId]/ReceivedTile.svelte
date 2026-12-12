<script lang="ts">
	import BookmarkSimpleIcon from "phosphor-svelte/lib/BookmarkSimpleIcon";
	import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
	import PlayCircleIcon from "phosphor-svelte/lib/PlayCircleIcon";

	import { receivedArchive } from "$lib/received/archive.svelte";
	import {
		archivableFromItem,
		type ReceivedItem,
	} from "$lib/received/received-media";
	import { firstFrameSrc } from "$lib/util/media";
	import { observeIntersection } from "$lib/util/observe-intersection";

	let { item, onOpen }: { item: ReceivedItem; onOpen: () => void } = $props();

	const archived = $derived(receivedArchive.isArchived(item.id));
	const saving = $derived(receivedArchive.isSaving(item.id));

	// Only tiles near the screen load anything: a person with hundreds of
	// saved items no longer reads every file at once.
	let near = $state(false);

	// Prefer the locally saved copy so the tile keeps working even if the
	// sender later deleted the original. Saved photos load straight from the
	// app's store, and so do saved videos (the app serves them in pieces);
	// only where that isn't possible does a copy get made, and only when near.
	// If the player can't use that address, go back to the copy.
	let directFailed = $state(false);
	const direct = $derived(
		archived && !directFailed ? receivedArchive.displayUrl(item.id) : null,
	);
	let localSrc = $state<string | null>(null);
	$effect(() => {
		if (!archived || direct || !near) {
			localSrc = null;
			return;
		}
		let alive = true;
		void receivedArchive.objectUrl(item.id).then((url) => {
			if (alive) localSrc = url;
		});
		return () => {
			alive = false;
		};
	});

	// Full-resolution source so thumbnails look sharp (the album thumbUrl is a
	// tiny, blurry preview); the saved copy is preferred when archived.
	const src = $derived(
		near ? (direct ?? localSrc ?? (archived ? null : item.url)) : null,
	);

	async function toggleArchive() {
		if (archived) await receivedArchive.remove(item.id);
		else await receivedArchive.save(archivableFromItem(item));
	}
</script>

<div
	class="relative aspect-square overflow-hidden bg-neutral-800"
	use:observeIntersection={{
		handle: () => (near = true),
		rootMargin: "800px",
		once: true,
	}}
>
	<button
		type="button"
		class="absolute inset-0 size-full"
		aria-label="Ver"
		onclick={onOpen}
	>
		{#if src === null}
			<!-- Not near the screen yet (or the saved copy is still loading). -->
		{:else if item.kind === "video"}
			<!-- svelte-ignore a11y_media_has_caption -->
			<video
				src={firstFrameSrc(src)}
				class="size-full object-cover"
				muted
				playsinline
				preload="metadata"
				onerror={() => {
					if (direct) directFailed = true;
				}}
			></video>
			<PlayCircleIcon
				weight="fill"
				class="absolute inset-0 m-auto size-10 text-white/90 drop-shadow"
			/>
		{:else}
			<img
				{src}
				alt=""
				class="size-full object-cover"
				loading="lazy"
				decoding="async"
				onerror={() => {
					if (direct) directFailed = true;
				}}
			/>
		{/if}
	</button>

	<button
		type="button"
		aria-label={archived ? "Quitar de guardados" : "Guardar"}
		class="absolute top-1 right-1 flex size-7 items-center justify-center rounded-full bg-black/60 text-white"
		onclick={() => void toggleArchive()}
	>
		{#if saving}
			<span
				class="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
			></span>
		{:else if archived}
			<CheckCircleIcon weight="fill" class="size-5 text-green-400" />
		{:else}
			<BookmarkSimpleIcon weight="regular" class="size-4" />
		{/if}
	</button>
</div>
