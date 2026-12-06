<script lang="ts">
	import { DEFAULT_URL, homeServer } from "$lib/backup/home-server.svelte";
	import { useScannedQr } from "$lib/backup/peer.svelte";
	import QrScanner from "$lib/components/QrScanner.svelte";
	import { Button } from "$lib/components/ui/button";

	let url = $state(homeServer.url);
	// The Baúl key is not something to show or edit by hand.
	let password = $state(homeServer.vault ? "" : homeServer.password);
	const changed = $derived(
		password !== "" &&
			(url.trim() !== homeServer.url || password !== homeServer.password),
	);
	let scanning = $state(false);
	let qrMessage = $state<string | null>(null);

	function startScan() {
		qrMessage = null;
		if (
			homeServer.configured &&
			!homeServer.vault &&
			!confirm(
				"Este celular ya está conectado con la clave del complemento (sube fotos y comparte cruzados). Con el QR del Baúl solo va a traer fotos y videos. ¿Seguir?",
			)
		)
			return;
		scanning = true;
	}

	function scanned(text: string) {
		scanning = false;
		qrMessage = useScannedQr(text);
		if (homeServer.vault) {
			url = homeServer.url;
			password = "";
		}
	}
	const syncing = $derived(
		homeServer.syncPhase === "up" || homeServer.syncPhase === "down",
	);
	const percent = $derived(
		homeServer.syncTotal === 0
			? homeServer.syncPhase === "done"
				? 100
				: 0
			: Math.round((homeServer.syncDone / homeServer.syncTotal) * 100),
	);
</script>

{#if homeServer.available}
	<div class="rounded-xl border p-4">
		<p class="text-base font-semibold">Copia automática en Home Assistant</p>
		<p class="mt-1 text-2xs text-muted-foreground">
			Cada foto y video guardado se copia solo a tu PC de Home Assistant,
			en Medios › Martins Grindr, una carpeta por persona. También se copian
			los ajustes de la app (frases, notas, corazones y estrellas, filtros)
			cada vez que cambian. La clave de Gemini no se manda. Funciona cuando
			el teléfono está en la misma red que esa PC.
		</p>

		<div class="mt-3 rounded-lg bg-secondary p-3">
			<Button size="sm" class="w-full" onclick={startScan}>
				Escanear QR del Baúl
			</Button>
			<p class="mt-2 text-2xs text-muted-foreground">
				Para otro celular, aunque tenga otra cuenta de Grindr: en Home
				Assistant abrí el Baúl › «Conectar un celular» y escaneá ese QR. Así
				este celular sube a Home Assistant las fotos y videos que guarda y trae
				los que están allá (menos los de personas que cruzaste acá). No borra
				nada y no toca tus cruzados ni frases.
			</p>
			{#if homeServer.vault}
				<p class="mt-2 text-sm font-semibold">
					Conectado al Baúl de {homeServer.url}
				</p>
			{/if}
			{#if qrMessage}
				<p class="mt-2 text-sm">{qrMessage}</p>
			{/if}
		</div>

		<p class="mt-3 text-2xs text-muted-foreground">
			O con la clave del complemento (tu celular principal):
		</p>
		<div class="mt-2 flex flex-col gap-2">
			<input
				class="rounded-lg border bg-secondary px-3 py-2 text-sm"
				type="url"
				inputmode="url"
				autocomplete="off"
				placeholder={DEFAULT_URL}
				bind:value={url}
			/>
			<input
				class="rounded-lg border bg-secondary px-3 py-2 text-sm"
				type="password"
				autocomplete="off"
				placeholder="Clave del complemento"
				bind:value={password}
			/>
			<div class="flex gap-2">
				<Button
					size="sm"
					disabled={!changed || password === ""}
					onclick={() => homeServer.configure(url, password)}
				>
					Guardar
				</Button>
				<Button
					size="sm"
					variant="secondary"
					disabled={!homeServer.configured || homeServer.running}
					onclick={() => void homeServer.sync()}
				>
					{homeServer.vault ? "Traer ahora" : "Copiar ahora"}
				</Button>
			</div>
		</div>

		<!-- Two-way: what the phone has and the server lacks goes up, and what
		     the server has and the phone lacks comes down. -->
		<div class="mt-3 rounded-lg bg-secondary p-3">
			<Button
				size="sm"
				class="w-full"
				disabled={!homeServer.configured ||
					syncing ||
					homeServer.syncPhase === "comparing"}
				onclick={() => void homeServer.fullSync()}
			>
				Sincronizar fotos y videos con Home Assistant
			</Button>
			<p class="mt-2 text-2xs text-muted-foreground">
				Compara lo guardado en el celular con lo de Home Assistant: sube al
				servidor lo que le falta y trae al celular lo que falta acá. No trae
				a las personas que cruzaste. Si Home Assistant tiene la misma cuenta
				de Grindr que este celular, también sincroniza cruzados, frases
				frecuentes y ajustes.
			</p>
			{#if homeServer.syncPhase === "comparing"}
				<p class="mt-2 text-sm font-semibold">Comparando…</p>
			{:else if homeServer.syncPhase !== null}
				<p class="mt-2 text-sm font-semibold">
					{#if homeServer.syncPhase === "done"}
						Listo · {homeServer.syncDone} de {homeServer.syncTotal}
					{:else}
						{homeServer.syncPhase === "up" ? "Subiendo" : "Trayendo"}… {homeServer.syncDone}
						de {homeServer.syncTotal} · faltan {homeServer.syncTotal -
							homeServer.syncDone}
					{/if}
				</p>
				<div class="mt-2 h-2 overflow-hidden rounded-full bg-input/40">
					<div
						class="h-full rounded-full bg-primary transition-[width]"
						style="width: {percent}%"
					></div>
				</div>
				<p class="mt-1 text-2xs text-muted-foreground">
					Al servidor: {homeServer.upDone}/{homeServer.upTotal} · Al
					celular: {homeServer.downDone}/{homeServer.downTotal}{homeServer.syncFailed >
					0
						? ` · ${homeServer.syncFailed} con error`
						: ""}
				</p>
				{#if homeServer.syncPhase === "done" && homeServer.settingsSynced !== null}
					<p class="mt-1 text-2xs text-muted-foreground">
						{homeServer.settingsSynced
							? "También se sincronizaron cruzados, frases y ajustes."
							: "Home Assistant tiene otra cuenta de Grindr (o no inició sesión): solo fotos y videos."}
					</p>
				{/if}
				{#if syncing}
					<Button
						size="sm"
						variant="secondary"
						class="mt-2"
						onclick={() => homeServer.cancelFullSync()}
					>
						Cancelar
					</Button>
				{/if}
				{#if homeServer.syncProblem}
					<p class="mt-1 text-2xs text-destructive">
						{homeServer.syncProblem}
					</p>
				{/if}
			{/if}
		</div>

		<p class="mt-2 text-2xs text-muted-foreground">
			{#if !homeServer.configured}
				Falta la clave: es la misma que pusiste en el complemento.
			{:else if syncing || homeServer.syncPhase === "comparing"}
				Sincronizando…
			{:else if homeServer.running}
				Copiando… {homeServer.sentThisPass} enviados{homeServer.pending > 0
					? `, faltan ${homeServer.pending}`
					: ""}
			{:else if homeServer.lastOk}
				Al día · {new Date(homeServer.lastOk).toLocaleString("es-AR")}
			{:else}
				Esperando la primera copia.
			{/if}
		</p>
		{#if homeServer.problem}
			<p class="mt-1 text-2xs text-destructive">
				No se pudo copiar: {homeServer.problem}
			</p>
		{/if}
	</div>

	{#if scanning}
		<QrScanner onResult={scanned} onClose={() => (scanning = false)} />
	{/if}
{/if}
