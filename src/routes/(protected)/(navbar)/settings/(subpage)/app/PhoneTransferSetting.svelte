<script lang="ts">
	import { renderSVG } from "uqr";
	import { onDestroy } from "svelte";

	import { peerTransfer, useScannedQr } from "$lib/backup/peer.svelte";
	import QrScanner from "$lib/components/QrScanner.svelte";
	import { Button } from "$lib/components/ui/button";

	let scanning = $state(false);
	let message = $state<string | null>(null);
	const qrSvg = $derived(
		peerTransfer.shareQr ? renderSVG(peerTransfer.shareQr, { border: 2 }) : null,
	);
	const percent = $derived(
		peerTransfer.total === 0
			? peerTransfer.phase === "done"
				? 100
				: 0
			: Math.round((peerTransfer.done / peerTransfer.total) * 100),
	);

	function scanned(text: string) {
		scanning = false;
		message = useScannedQr(text);
	}

	// Leaving the settings stops sharing: the QR is only valid while shown.
	onDestroy(() => {
		if (peerTransfer.shareQr) peerTransfer.stopSharing();
	});
</script>

{#if peerTransfer.available}
	<div class="rounded-xl border p-4">
		<p class="text-base font-semibold">Pasar fotos y videos entre celulares</p>
		<p class="mt-1 text-2xs text-muted-foreground">
			Sin Home Assistant: los dos celulares en el mismo Wi-Fi (sirve cualquier
			red, también fuera de casa). Un celular muestra su QR y el otro lo
			escanea. Solo pasan fotos y videos, cifrados; no pasan cruzados, frases
			ni chats, y no se borra nada en ninguno. Cada celular usa sus propios
			cruzados para decidir qué no traer.
		</p>

		<!-- Sharing side -->
		<div class="mt-3 rounded-lg bg-secondary p-3">
			{#if peerTransfer.shareQr && qrSvg}
				<p class="text-sm font-semibold">
					Escaneá este QR con el otro celular ({peerTransfer.shareCount} fotos y
					videos)
				</p>
				<div class="mx-auto mt-2 w-64 max-w-full rounded-lg bg-white p-2">
					{@html qrSvg}
				</div>
				<p class="mt-2 text-2xs text-muted-foreground">
					Dejá esta pantalla abierta hasta que el otro termine. El QR deja de
					servir al tocar «Listo».
				</p>
				<Button
					size="sm"
					variant="secondary"
					class="mt-2 w-full"
					onclick={() => peerTransfer.stopSharing()}
				>
					Listo
				</Button>
			{:else}
				<Button
					size="sm"
					class="w-full"
					onclick={() => void peerTransfer.startSharing()}
				>
					Mostrar mi QR (dar fotos a otro celular)
				</Button>
			{/if}
			{#if peerTransfer.shareProblem}
				<p class="mt-2 text-2xs text-destructive">
					{peerTransfer.shareProblem}
				</p>
			{/if}
		</div>

		<!-- Receiving side -->
		<div class="mt-3 rounded-lg bg-secondary p-3">
			<Button
				size="sm"
				class="w-full"
				disabled={peerTransfer.busy}
				onclick={() => {
					message = null;
					scanning = true;
				}}
			>
				Escanear QR (recibir de otro celular)
			</Button>
			{#if message}
				<p class="mt-2 text-sm">{message}</p>
			{/if}
			{#if peerTransfer.phase === "comparing"}
				<p class="mt-2 text-sm font-semibold">Comparando…</p>
			{:else if peerTransfer.phase !== null}
				<p class="mt-2 text-sm font-semibold">
					{#if peerTransfer.phase === "done"}
						Listo · {peerTransfer.done - peerTransfer.failed} de {peerTransfer.total}
						traídos
					{:else}
						Trayendo… {peerTransfer.done} de {peerTransfer.total}
					{/if}
				</p>
				<div class="mt-2 h-2 overflow-hidden rounded-full bg-input/40">
					<div
						class="h-full rounded-full bg-primary transition-[width]"
						style="width: {percent}%"
					></div>
				</div>
				<p class="mt-1 text-2xs text-muted-foreground">
					{peerTransfer.skippedCrossed > 0
						? `${peerTransfer.skippedCrossed} no se traen porque son de personas que cruzaste acá`
						: ""}{peerTransfer.failed > 0
						? ` · ${peerTransfer.failed} con error`
						: ""}
				</p>
				{#if peerTransfer.busy}
					<Button
						size="sm"
						variant="secondary"
						class="mt-2"
						onclick={() => peerTransfer.cancel()}
					>
						Cancelar
					</Button>
				{/if}
				{#if peerTransfer.problem}
					<p class="mt-1 text-2xs text-destructive">{peerTransfer.problem}</p>
				{/if}
			{/if}
		</div>
	</div>

	{#if scanning}
		<QrScanner onResult={scanned} onClose={() => (scanning = false)} />
	{/if}
{/if}
