<script lang="ts">
	import FolderOpenIcon from "phosphor-svelte/lib/FolderOpenIcon";
	import { toast } from "svelte-sonner";

	import { getMyAlbums } from "$lib/api/messaging/albums";
	import { albumShares } from "$lib/chat/album-shares.svelte";
	import { replyStatus } from "$lib/grid/reply-status.svelte";
	import AlbumTile from "$lib/components/album/AlbumTile.svelte";
	import MediaGrid from "$lib/components/shared/MediaGrid.svelte";
	import * as Empty from "$lib/components/ui/empty";
	import { SelectionSet } from "$lib/util/selection.svelte";
	import type { MyAlbum } from "$lib/model/messaging/albums";
	import { getConversationState } from "../../../conversation-state.svelte";
	import type { TabSelection } from "../tabs";
	import { AlbumShareActions } from "./album-share-actions.svelte";

	let {
		onClose,
		onSelectionChange,
	}: {
		onClose: () => void;
		onSelectionChange: (selection: TabSelection) => void;
	} = $props();

	const conversationState = $derived(getConversationState()());
	const profileId = $derived(conversationState.profile?.profileId ?? null);
	const selected = new SelectionSet<number>(10);
	const shareActions = new AlbumShareActions();

	let albums = $state<MyAlbum[] | null>(null);
	let error = $state<unknown>(null);
	let pendingUnshares = $state(0);

	const locked = $derived(pendingUnshares > 0);

	function isShared(albumId: number): boolean {
		return (
			profileId !== null &&
			albumShares.isSharedWith({ albumId, profileId }) === true
		);
	}

	const firstSelected = $derived(selected.values()[0]);
	const mode = $derived.by(() => {
		if (firstSelected !== undefined && isShared(firstSelected))
			return "unsharing";
		else return "sharing";
	});
	const label = $derived.by(() => {
		switch (mode) {
			case "sharing":
				return "Share";
			case "unsharing":
				return "Unshare";
		}
	});

	function isCompatible(albumId: number): boolean {
		const isAlbumShared = isShared(albumId);
		return (
			firstSelected === undefined ||
			isAlbumShared === (mode === "unsharing")
		);
	}

	async function load() {
		albums = null;
		error = null;
		try {
			albums = (await getMyAlbums()).albums;
		} catch (err) {
			console.error(err);
			error = err;
		}
	}

	void load();

	$effect(() => {
		if (albums === null) return;
		void shareActions.load({
			albumIds: albums.map((album) => album.albumId),
		});
	});

	function toggleSelected(albumId: number) {
		selected.toggle(albumId);
		onSelectionChange({ count: selected.size, label });
	}

	function share({
		albumId,
		profileId,
	}: {
		albumId: number;
		profileId: number;
	}) {
		shareActions
			.update({ albumId, profileId, shared: true })
			.catch((err: unknown) => {
				console.error(err);
				toast.error("Couldn't share album");
			});
	}

	async function unshare({
		albumId,
		profileId,
	}: {
		albumId: number;
		profileId: number;
	}) {
		pendingUnshares++;
		try {
			await shareActions.update({ albumId, profileId, shared: false });
		} catch (err) {
			console.error(err);
			toast.error("Couldn't unshare album");
			selected.add(albumId);
			onSelectionChange({ count: selected.size, label });
		} finally {
			pendingUnshares--;
		}
	}

	// "Reenviar": stop sharing and share again, so it shows up anew in the
	// chat. Hold the album for "Dejar de compartir".
	let busyAlbum = $state<number | null>(null);
	let menuFor = $state<number | null>(null);
	let pressTimer: ReturnType<typeof setTimeout> | null = null;
	let longPressed = false;

	async function resend(albumId: number) {
		if (profileId === null || busyAlbum !== null) return;
		const target = profileId;
		busyAlbum = albumId;
		pendingUnshares++;
		try {
			await shareActions.update({
				albumId,
				profileId: target,
				shared: false,
			});
			await shareActions.update({ albumId, profileId: target, shared: true });
			replyStatus.markSharedAlbum(target);
			toast.success("Álbum reenviado");
		} catch (err) {
			console.error(err);
			toast.error("No se pudo reenviar el álbum");
		} finally {
			pendingUnshares--;
			busyAlbum = null;
		}
	}

	async function stopSharing(albumId: number) {
		menuFor = null;
		if (profileId === null) return;
		busyAlbum = albumId;
		try {
			await unshare({ albumId, profileId });
		} finally {
			busyAlbum = null;
		}
	}

	function pressStart(albumId: number) {
		longPressed = false;
		clearPress();
		if (!isShared(albumId) || locked) return;
		pressTimer = setTimeout(() => {
			longPressed = true;
			menuFor = albumId;
		}, 500);
	}

	function clearPress() {
		if (pressTimer !== null) {
			clearTimeout(pressTimer);
			pressTimer = null;
		}
	}

	export function submitSelection() {
		if (albums === null || profileId === null) return;
		const target = profileId;
		const albumIds = selected.values();
		const submitted = mode;
		selected.clear();
		onSelectionChange({ count: 0, label });
		if (submitted === "unsharing") {
			for (const albumId of albumIds)
				void unshare({ albumId, profileId: target });
			return;
		}
		onClose();
		for (const albumId of albumIds) share({ albumId, profileId: target });
	}
</script>

<MediaGrid
	items={albums}
	key={(album) => album.albumId}
	empty={albums?.length === 0}
	{error}
	onRetry={() => void load()}
	skeletons={9}
	{selected}
	gridClass="[--photo-grid-aspect:3/4]"
>
	{#snippet emptyState()}
		<Empty.Root>
			<Empty.Header>
				<Empty.Media variant="icon">
					<FolderOpenIcon weight="fill" />
				</Empty.Media>
				<Empty.Title>No albums yet</Empty.Title>
				<Empty.Description>
					Albums you create appear here, ready to share.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{/snippet}
	{#snippet tile(album)}
		{@const isSelected = selected.has(album.albumId)}
		{@const isIncompatible = !isCompatible(album.albumId)}
		{@const isSelectable =
			album.isShareable &&
			!isIncompatible &&
			!locked &&
			shareActions.isResolved(album.albumId)}
		{@const albumShared = isShared(album.albumId)}
		<div
			class="relative"
			role="presentation"
			onpointerdown={() => pressStart(album.albumId)}
			onpointerup={clearPress}
			onpointerleave={clearPress}
			onpointercancel={clearPress}
			oncontextmenu={(event) => {
				if (albumShared) event.preventDefault();
			}}
			onclickcapture={(event) => {
				// A long press opens the menu; it isn't also a tap.
				if (longPressed) {
					longPressed = false;
					event.preventDefault();
					event.stopPropagation();
				}
			}}
		>
			<AlbumTile
				{album}
				selected={isSelected}
				shared={albumShared}
				shareLocked={!album.isShareable}
				dimmed={isIncompatible || locked}
				disabled={!isSelectable}
				clickable={isSelectable && (selected.canSelectMore || isSelected)}
				onclick={() => toggleSelected(album.albumId)}
			/>
			{#if albumShared && album.isShareable && selected.size === 0 && menuFor !== album.albumId}
				<button
					type="button"
					class="absolute top-1/2 left-1/2 z-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-lg disabled:opacity-60"
					disabled={busyAlbum !== null || locked}
					onclick={() => void resend(album.albumId)}
				>
					{busyAlbum === album.albumId ? "Reenviando…" : "Reenviar"}
				</button>
			{/if}
			{#if menuFor === album.albumId}
				<div
					class="absolute inset-0 z-4 flex flex-col items-center justify-center gap-2 rounded-[inherit] bg-black/70 p-2"
				>
					<button
						type="button"
						class="w-full rounded-full bg-destructive px-3 py-2 text-sm font-semibold text-white"
						onclick={() => void stopSharing(album.albumId)}
					>
						Dejar de compartir
					</button>
					<button
						type="button"
						class="w-full rounded-full bg-secondary px-3 py-2 text-sm"
						onclick={() => (menuFor = null)}
					>
						Cancelar
					</button>
				</div>
			{/if}
		</div>
	{/snippet}
</MediaGrid>
