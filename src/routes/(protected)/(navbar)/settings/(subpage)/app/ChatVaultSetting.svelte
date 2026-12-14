<script lang="ts">
	import { chatVault } from "$lib/chat/chat-vault.svelte";
	import { Button } from "$lib/components/ui/button";

	let pass = $state(chatVault.pass);
	const keyChanged = $derived(pass !== chatVault.pass);
</script>

<div class="rounded-xl border p-4">
	<p class="text-base font-semibold">Chats viejos</p>
	<p class="mt-1 text-2xs text-muted-foreground">
		{#if chatVault.web}
			El texto de tus chats se puede guardar en este servidor cerrado con una
			clave propia, distinta de la del complemento. Sin esa clave nadie que
			entre acá o sincronice puede leerlos. La clave no se guarda en el
			servidor: escribila cada vez.
		{:else}
			La app guarda en este celular el texto de tus chats (no fotos ni
			audios), también de los que ya no están en Grindr. Con una clave
			propia, distinta de la del complemento, se guarda además una copia
			cerrada en Home Assistant. No viaja con la sincronización normal y sin
			esa clave nadie que se conecte a tu servidor puede leerla. Los chats
			solo vuelven con el botón «Traer chats».
		{/if}
	</p>

	<div class="mt-3 flex flex-col gap-2">
		<input
			class="rounded-lg border bg-secondary px-3 py-2 text-sm"
			type="password"
			autocomplete="off"
			placeholder="Clave de chats"
			bind:value={pass}
		/>
		{#if !chatVault.web}
			<Button
				size="sm"
				variant="secondary"
				disabled={!keyChanged}
				onclick={() => chatVault.remember(pass)}
			>
				{pass === "" && chatVault.pass !== ""
					? "Olvidar la clave en este celular"
					: "Recordar la clave en este celular"}
			</Button>
		{/if}
		<div class="flex gap-2">
			<Button
				size="sm"
				class="flex-1"
				disabled={pass === "" || chatVault.busy || !chatVault.available}
				onclick={() => void chatVault.bring(pass)}
			>
				Traer chats
			</Button>
			<Button
				size="sm"
				variant="secondary"
				class="flex-1"
				disabled={pass === "" || chatVault.busy || !chatVault.available}
				onclick={() => void chatVault.save(pass)}
			>
				Guardar copia ahora
			</Button>
		</div>
	</div>

	<p class="mt-2 text-2xs text-muted-foreground">
		{#if !chatVault.available}
			Primero conectá este celular con la clave del complemento (arriba). Con
			el QR del Baúl no se puede.
		{:else if chatVault.busy}
			Trabajando…
		{:else if !chatVault.web && chatVault.pass !== ""}
			Con la clave recordada, la copia se actualiza sola cuando hay mensajes
			nuevos y el celular está en la red de casa.
		{:else}
			Si perdés la clave, la copia no se puede abrir: no hay forma de
			recuperarla.
		{/if}
	</p>
	{#if chatVault.message}
		<p class="mt-1 text-sm">{chatVault.message}</p>
	{/if}
	{#if chatVault.problem}
		<p class="mt-1 text-2xs text-destructive">{chatVault.problem}</p>
	{/if}
</div>
