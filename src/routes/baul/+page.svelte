<script lang="ts">
	// The "Baúl": every photo and video saved on the home server, by person.
	// Opens with the server's own password, without a Grindr account, so the
	// backup is still there if the account is lost or changed. From here a
	// phone with any Grindr account can be connected (QR) to take a copy.
	// Read only: nothing here deletes or changes a file.

	import { onMount } from "svelte";
	import { renderSVG } from "uqr";

	import { isWebServer } from "$lib/platform/os";
	import { observeIntersection } from "$lib/util/observe-intersection";
	import { uniqueBy } from "$lib/util/unique-by";
	import { type BaulEntry, type BaulPerson, groupByPerson } from "./baul";

	let entries = $state<BaulEntry[]>([]);
	let loading = $state(true);
	let problem = $state<string | null>(null);
	let search = $state("");
	let person = $state<BaulPerson | null>(null);
	let viewing = $state<number | null>(null);
	let qr = $state<string | null>(null);
	let qrProblem = $state<string | null>(null);
	/** Videos whose tile came near the screen (they load only then). */
	let nearVideos = $state<Record<string, true>>({});
	const web = isWebServer();

	const people = $derived(groupByPerson(entries));
	const shown = $derived.by(() => {
		const text = search.trim().toLowerCase();
		if (text === "") return people;
		return people.filter(
			(p) =>
				p.name.toLowerCase().includes(text) ||
				String(p.profileId).includes(text),
		);
	});
	const current = $derived(
		person !== null && viewing !== null
			? (person.items[viewing] ?? null)
			: null,
	);
	const videos = $derived(entries.filter((e) => e.kind === "video").length);

	const fileUrl = (entry: BaulEntry) =>
		`/api/sync/item/${encodeURIComponent(entry.fileName)}`;

	onMount(async () => {
		if (!web) {
			loading = false;
			return;
		}
		try {
			const response = await fetch("/api/sync/manifest", {
				cache: "no-store",
			});
			if (!response.ok)
				throw new Error(`el servidor respondió ${response.status}`);
			const body = (await response.json()) as { entries?: unknown };
			entries = Array.isArray(body.entries)
				? (body.entries as BaulEntry[]).filter(
						(e) => e && typeof e.fileName === "string",
					)
				: [];
		} catch (error) {
			problem = String(error);
		} finally {
			loading = false;
		}
	});

	async function showQr() {
		qrProblem = null;
		try {
			const response = await fetch("/api/vault/key", {
				cache: "no-store",
			});
			if (!response.ok)
				throw new Error(`el servidor respondió ${response.status}`);
			const { key } = (await response.json()) as { key?: unknown };
			if (typeof key !== "string")
				throw new Error("el servidor no dio la llave");
			qr = renderSVG(
				JSON.stringify({ og: "baul", u: location.origin, k: key }),
				{ border: 2, whiteColor: "#ffffff", blackColor: "#000000" },
			);
		} catch (error) {
			qrProblem = String(error);
		}
	}

	function onKey(event: KeyboardEvent) {
		if (viewing === null || person === null) return;
		if (event.key === "Escape") viewing = null;
		else if (event.key === "ArrowRight")
			viewing = Math.min(viewing + 1, person.items.length - 1);
		else if (event.key === "ArrowLeft") viewing = Math.max(viewing - 1, 0);
	}

	const day = (time: number) =>
		new Date(time).toLocaleDateString("es-AR", {
			day: "numeric",
			month: "short",
			year: "numeric",
		});
</script>

<svelte:head>
	<title>Baúl · Martins Grindr</title>
</svelte:head>
<svelte:window onkeydown={onKey} />

<main
	class="mx-auto flex min-h-dvh max-w-5xl flex-col gap-4 p-4 text-foreground"
>
	<header class="flex flex-wrap items-center gap-3">
		{#if person}
			<button
				type="button"
				class="rounded-full bg-secondary px-3 py-1.5 text-sm"
				onclick={() => (person = null)}>← Personas</button
			>
			<h1 class="text-xl font-semibold">{person.name}</h1>
			<span class="text-sm text-muted-foreground"
				>{person.items.length} archivos</span
			>
		{:else}
			<h1 class="text-xl font-semibold">Baúl</h1>
			{#if !loading && web}
				<span class="text-sm text-muted-foreground">
					{entries.length} archivos ({entries.length - videos} fotos, {videos}
					videos) de {people.length} personas
				</span>
			{/if}
			<div class="ms-auto flex gap-2">
				{#if web}
					<button
						type="button"
						class="rounded-full bg-primary px-3 py-1.5 text-sm text-primary-foreground"
						onclick={showQr}>Conectar un celular</button
					>
				{/if}
				<a
					href="/"
					class="rounded-full bg-secondary px-3 py-1.5 text-sm"
					>Ir a la app</a
				>
			</div>
		{/if}
	</header>

	{#if !web}
		<p class="text-muted-foreground">
			El Baúl de Home Assistant se abre desde su página web. En el celular
			llega con la próxima versión.
		</p>
	{:else if loading}
		<p class="text-muted-foreground">Cargando…</p>
	{:else if problem}
		<p class="text-destructive">No se pudo leer el Baúl: {problem}</p>
	{:else if person}
		<div class="grid grid-cols-3 gap-1 sm:grid-cols-4 md:grid-cols-6">
			{#each uniqueBy(person.items, (e) => e.id) as entry, index (entry.id)}
				<button
					type="button"
					class="relative aspect-square overflow-hidden rounded bg-secondary"
					onclick={() => (viewing = index)}
				>
					{#if entry.kind === "video"}
						<!-- Only near the screen: every video loading at once
							left the photos waiting behind them. -->
						<span
							class="absolute inset-0"
							use:observeIntersection={{
								handle: () =>
									(nearVideos = {
										...nearVideos,
										[entry.id]: true,
									}),
								rootMargin: "600px",
								once: true,
							}}
						></span>
						{#if nearVideos[entry.id]}
							<video
								src={`${fileUrl(entry)}#t=0.001`}
								preload="metadata"
								muted
								playsinline
								class="size-full object-cover"
							></video>
						{/if}
						<span
							class="absolute right-1 bottom-1 rounded bg-black/60 px-1 text-xs text-white"
							>▶</span
						>
					{:else}
						<img
							src={fileUrl(entry)}
							alt=""
							loading="lazy"
							decoding="async"
							class="size-full object-cover"
						/>
					{/if}
				</button>
			{/each}
		</div>
	{:else}
		<input
			type="search"
			bind:value={search}
			placeholder="Buscar por nombre o número de perfil"
			class="w-full rounded-full bg-secondary px-4 py-2 text-sm"
		/>
		{#if shown.length === 0}
			<p class="text-muted-foreground">No hay nadie con ese nombre.</p>
		{/if}
		<div class="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
			{#each uniqueBy(shown, (p) => p.profileId) as p (p.profileId)}
				{@const cover = p.items.find((e) => e.kind !== "video") ?? null}
				<button
					type="button"
					class="flex flex-col overflow-hidden rounded-lg bg-secondary text-left [content-visibility:auto]"
					onclick={() => (person = p)}
				>
					<div class="aspect-square w-full bg-black/20">
						{#if cover}
							<img
								src={fileUrl(cover)}
								alt=""
								loading="lazy"
								decoding="async"
								class="size-full object-cover"
							/>
						{/if}
					</div>
					<div class="flex flex-col p-2">
						<span class="truncate text-sm font-medium"
							>{p.name}</span
						>
						<span class="text-xs text-muted-foreground"
							>{p.items.length} · {day(p.latest)}</span
						>
					</div>
				</button>
			{/each}
		</div>
	{/if}
</main>

{#if person && viewing !== null && current}
	{@const entry = current}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/90"
		role="dialog"
		aria-modal="true"
		aria-label="Foto o video"
	>
		{#key entry.id}
			{#if entry.kind === "video"}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					src={fileUrl(entry)}
					controls
					autoplay
					class="max-h-full max-w-full"
				></video>
			{:else}
				<img
					src={fileUrl(entry)}
					alt=""
					class="max-h-full max-w-full object-contain"
				/>
			{/if}
		{/key}
		<button
			type="button"
			class="absolute top-3 right-3 rounded-full bg-white/15 px-3 py-1.5 text-white"
			onclick={() => (viewing = null)}>Cerrar</button
		>
		{#if viewing > 0}
			<button
				type="button"
				aria-label="Anterior"
				class="absolute top-1/2 left-2 rounded-full bg-white/15 px-3 py-2 text-white"
				onclick={() => (viewing = (viewing ?? 1) - 1)}>‹</button
			>
		{/if}
		{#if viewing < person.items.length - 1}
			<button
				type="button"
				aria-label="Siguiente"
				class="absolute top-1/2 right-2 rounded-full bg-white/15 px-3 py-2 text-white"
				onclick={() => (viewing = (viewing ?? 0) + 1)}>›</button
			>
		{/if}
		<span class="absolute bottom-3 text-sm text-white/80"
			>{viewing + 1} / {person.items.length} · {day(
				entry.sentAt ?? entry.savedAt,
			)}</span
		>
	</div>
{/if}

{#if qr !== null || qrProblem !== null}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
		role="dialog"
		aria-modal="true"
		aria-label="Conectar un celular"
	>
		<div
			class="flex max-w-sm flex-col items-center gap-3 rounded-xl bg-popover p-5 text-center"
		>
			<h2 class="text-lg font-semibold">Conectar un celular</h2>
			{#if qr}
				<div class="w-64 rounded bg-white p-2">{@html qr}</div>
				<p class="text-sm text-muted-foreground">
					En la app del otro celular, conectado a este mismo wifi,
					tocá "Escanear QR del Baúl". Va a poder bajar y subir fotos
					y videos, tenga la cuenta de Grindr que tenga. No ve tus
					chats, ni tus cruzados, ni tu sesión.
				</p>
			{:else}
				<p class="text-destructive">
					No se pudo armar el QR: {qrProblem}
				</p>
			{/if}
			<button
				type="button"
				class="rounded-full bg-secondary px-4 py-1.5 text-sm"
				onclick={() => {
					qr = null;
					qrProblem = null;
				}}>Cerrar</button
			>
		</div>
	</div>
{/if}
