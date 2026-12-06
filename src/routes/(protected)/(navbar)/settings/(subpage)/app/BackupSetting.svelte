<script lang="ts">
	import { isTauri } from "@tauri-apps/api/core";

	import { backup } from "$lib/backup/backup.svelte";
	import { Button } from "$lib/components/ui/button";
	import { receivedArchive } from "$lib/received/archive.svelte";

	let includeChats = $state(true);
	let picker = $state<HTMLInputElement | null>(null);

	const percent = $derived(
		backup.total > 0 ? Math.round((backup.done / backup.total) * 100) : null,
	);

	const native = isTauri();
	const target = $derived(backup.target);
	const canUpdate = $derived(native && target?.uri != null);
</script>

<div class="rounded-xl border p-4">
	<p class="text-base font-semibold">Backup</p>
	<p class="mt-1 text-2xs text-muted-foreground">
		Guarda en un archivo .zip las fotos y videos recibidos ({receivedArchive
			.all.length}), los ajustes de la app (notas, frases, saludo,
		descartados, filtros) y una copia de los chats para leer. Se puede
		abrir con cualquier administrador de archivos. Si reinstalás la app, lo
		restaurás desde acá.
	</p>

	<label class="mt-3 flex items-start gap-3 rounded-lg bg-secondary p-3">
		<input
			type="checkbox"
			class="mt-0.5 size-5 shrink-0"
			checked={receivedArchive.galleryVisible}
			onchange={(event) =>
				void receivedArchive.setGalleryVisible(event.currentTarget.checked)}
		/>
		<span class="text-sm">
			<span class="font-semibold">Mostrar en la galería</span>
			<span class="block text-2xs text-muted-foreground">
				Cada foto y video guardado también se copia al teléfono, una
				carpeta por persona. Esa copia no depende de la app. Tildado, va a
				Imágenes → Martins Grindr y se ve en Galería y Google Fotos.
				Destildado, se mueve a Documentos → .Martins Grindr, que Galería y
				Google Fotos no muestran; se ve con un administrador de archivos.
			</span>
			{#if receivedArchive.galleryProblem}
				<span class="mt-1 block text-2xs text-destructive">
					No se pudo cambiar: {receivedArchive.galleryProblem}
				</span>
			{/if}
		</span>
	</label>

	{#if receivedArchive.lost > 0}
		<div class="mt-3 rounded-lg border border-destructive/50 p-3 text-sm">
			<p class="font-semibold text-destructive">
				Faltaban {receivedArchive.lost} fotos/videos guardados
			</p>
			<p class="mt-1 text-2xs text-muted-foreground">
				Sus archivos ya no estaban en el teléfono. Las que siguen en Grindr
				se vuelven a guardar al entrar a cada persona en Recibidos. Si tenés
				un backup que las incluya, "Restaurar backup" las recupera. Desde
				esta versión se guardan en un lugar que Android no borra para
				liberar espacio.
			</p>
		</div>
	{/if}

	{#if target}
		<div class="mt-3 rounded-lg bg-secondary p-3 text-sm">
			<p class="font-semibold">Tu backup</p>
			<p class="mt-1 break-all">{target.name}</p>
			<p class="text-2xs text-muted-foreground">
				En {target.label}{target.updatedAt
					? ` · ${new Date(target.updatedAt).toLocaleString("es-AR")}`
					: ""}
			</p>
		</div>
	{/if}

	{#if backup.running}
		<div class="mt-3 rounded-lg bg-secondary p-3">
			<p class="text-sm font-semibold">
				{backup.step}
				{#if backup.total > 0}
					· {backup.done}/{backup.total}
				{:else if backup.done > 0}
					· {backup.done}
				{/if}
			</p>
			{#if percent !== null}
				<div class="mt-2 h-1.5 overflow-hidden rounded-full bg-input/40">
					<div
						class="h-full rounded-full bg-primary"
						style="width: {percent}%"
					></div>
				</div>
			{/if}
			<p class="mt-2 text-2xs text-muted-foreground">
				Podés seguir usando la app mientras tanto.
			</p>
			<Button
				size="sm"
				variant="secondary"
				class="mt-2"
				onclick={() => backup.cancel()}
			>
				Cancelar
			</Button>
		</div>
	{:else if backup.pending}
		{@const pending = backup.pending}
		<div class="mt-3 rounded-lg bg-secondary p-3">
			<p class="text-sm font-semibold">¿Restaurar este backup?</p>
			<p class="mt-1 text-2xs text-muted-foreground">
				{pending.createdAt
					? `Creado el ${new Date(pending.createdAt).toLocaleString("es-AR")}. `
					: ""}Tiene {pending.items.length} fotos/videos; {pending.newItems}
				no están en este teléfono y se van a agregar. Los ajustes se juntan
				con los que tenés ahora (cruzados, notas y frases de los dos; si
				algo está en ambos, queda el del teléfono). No se borra nada de lo
				recibido que ya tengas.
			</p>
			<div class="mt-2 flex gap-2">
				<Button size="sm" onclick={() => void backup.restore()}>
					Restaurar
				</Button>
				<Button
					size="sm"
					variant="secondary"
					onclick={() => backup.discardPending()}
				>
					Cancelar
				</Button>
			</div>
		</div>
	{:else}
		<label class="mt-3 flex items-center gap-2 text-sm">
			<input type="checkbox" bind:checked={includeChats} class="size-4" />
			Incluir el texto de los chats (tarda más)
		</label>
		<div class="mt-3 flex flex-col gap-2">
			{#if canUpdate}
				<Button
					size="sm"
					onclick={() =>
						void backup.exportAll({ includeChats, destination: "update" })}
				>
					Actualizar este backup
				</Button>
			{/if}
			<Button
				size="sm"
				variant={canUpdate ? "secondary" : "default"}
				onclick={() =>
					void backup.exportAll({ includeChats, destination: "downloads" })}
			>
				Nuevo backup en Descargas
			</Button>
			{#if native}
				<Button
					size="sm"
					variant="secondary"
					onclick={() =>
						void backup.exportAll({ includeChats, destination: "pick" })}
				>
					Elegir dónde guardarlo (Drive, otra carpeta…)
				</Button>
			{/if}
			<Button
				size="sm"
				variant="secondary"
				onclick={() => picker?.click()}
			>
				Restaurar backup
			</Button>
		</div>
		<ul
			class="mt-3 list-disc space-y-1 pl-4 text-2xs text-muted-foreground"
		>
			{#if canUpdate}
				<li>
					<b>Actualizar</b>: reemplaza ese mismo archivo por uno al día,
					sin crear otro. Conserva las fotos y chats que tenía aunque ya
					no estén en el teléfono.
				</li>
			{/if}
			<li>
				<b>Descargas</b>: crea un archivo nuevo llamado
				backup-martins-grindr-FECHA.zip en Descargas → Martins Grindr, en
				la memoria del teléfono (no dentro de la app). Si desinstalás la
				app o cerrás sesión, el archivo queda ahí; solo se borra si lo
				borrás vos. Para restaurarlo después: "Restaurar backup" y elegís
				ese archivo.
			</li>
			<li>
				<b>Ojo</b>: en Descargas se pierde si se pierde, se roba o se
				resetea el teléfono. Para tenerlo a salvo de eso, guardalo también
				en Drive con "Elegir dónde guardarlo".
			</li>
			{#if native}
				<li>
					<b>Elegir dónde</b>: abre el selector de Android. Ahí podés
					elegir Google Drive (con la app de Drive instalada y tu cuenta
					de Gmail), otra carpeta, y cambiar el nombre. Si elegís un
					archivo que ya existe, se reemplaza. Además queda siempre una
					copia en Descargas → Martins Grindr, en el teléfono: así el
					backup está en los dos lugares.
				</li>
				<li>
					<b>Para recuperarlo</b> (por ejemplo después de reinstalar):
					"Restaurar backup" abre el mismo selector; ahí elegís Drive (o
					Descargas → Martins Grindr) y el archivo. No hace falta iniciar
					sesión en la app: usa la cuenta de Google del teléfono.
				</li>
			{/if}
			<li>
				El último archivo que guardes queda como "tu backup" para
				actualizarlo después.
			</li>
		</ul>
	{/if}

	{#if backup.lastResult && !backup.running}
		<p class="mt-3 text-2xs text-muted-foreground">{backup.lastResult}</p>
	{/if}

	<input
		bind:this={picker}
		type="file"
		accept=".zip,application/zip"
		class="hidden"
		onchange={(event) => {
			const input = event.currentTarget;
			const file = input.files?.[0];
			input.value = "";
			if (file) void backup.inspect(file);
		}}
	/>
</div>
