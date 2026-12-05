// Shows unexpected errors on screen (red box at the top, tap to close), so a
// screen that silently refuses to open says why. Plain DOM on purpose: it must
// work even when the Svelte app itself is the thing failing.

declare const __OG_APP_VERSION__: string | undefined;

const MAX_SHOWN = 4;
const STACK_LINES = 14;
let box: HTMLDivElement | null = null;
const seen = new Set<string>();

/** Pages visited lately, oldest first: the error may come from an earlier one. */
const visited: string[] = [];
function notePage(): void {
	const path = location.pathname;
	if (visited.at(-1) !== path) visited.push(path);
	if (visited.length > 5) visited.shift();
}

function appVersion(): string {
	return typeof __OG_APP_VERSION__ === "string" ? __OG_APP_VERSION__ : "?";
}

function context(): string {
	const now = new Date();
	const time = now.toLocaleTimeString("es-AR", { hour12: false });
	const pages =
		visited.length > 1
			? `\nantes: ${visited.slice(0, -1).join(" → ")}`
			: "";
	return `versión ${appVersion()} · ${time} · página ${location.pathname}${pages}`;
}

function describe(error: unknown): string {
	if (error instanceof Error) {
		const stack = (error.stack ?? "")
			.split("\n")
			.slice(0, STACK_LINES)
			.join("\n");
		const text = stack.includes(error.message)
			? stack
			: `${error.message}\n${stack}`;
		const cause =
			error.cause === undefined
				? ""
				: `\ncausa: ${describe(error.cause)}`;
		return text + cause;
	}
	try {
		return typeof error === "string" ? error : JSON.stringify(error);
	} catch {
		return String(error);
	}
}

/** Browser chatter that breaks nothing. */
const HARMLESS = [/ResizeObserver loop/i];

export function showError(where: string, error: unknown): void {
	if (typeof document === "undefined") return;
	const detail = `${where}: ${describe(error)}`;
	if (HARMLESS.some((pattern) => pattern.test(detail))) return;
	if (seen.has(detail) || seen.size >= 50) return;
	seen.add(detail);
	const text = `${context()}\n${detail}`;
	if (!box) {
		box = document.createElement("div");
		box.setAttribute("role", "alert");
		box.style.cssText =
			"position:fixed;top:env(safe-area-inset-top,0);left:0;right:0;z-index:2147483647;" +
			"max-height:60vh;overflow:auto;background:#7f1d1d;color:#fff;font:12px/1.35 monospace;" +
			"padding:8px 10px;white-space:pre-wrap;word-break:break-word;";
		const hint = document.createElement("div");
		hint.textContent =
			"Error (tocá para cerrar, mandale captura a Claude):";
		hint.style.cssText = "font-weight:bold;margin-bottom:4px";
		const copy = document.createElement("button");
		copy.type = "button";
		copy.textContent = "Copiar todo";
		copy.style.cssText =
			"float:right;margin-left:8px;padding:2px 8px;border:1px solid #fca5a5;" +
			"border-radius:4px;background:#991b1b;color:#fff;font:inherit";
		copy.addEventListener("click", (event) => {
			event.stopPropagation();
			const all = [...(box?.querySelectorAll("[data-og-error]") ?? [])]
				.map((node) => node.textContent ?? "")
				.join("\n\n");
			void navigator.clipboard
				?.writeText(all)
				.then(() => (copy.textContent = "Copiado"))
				.catch(() => (copy.textContent = "No se pudo copiar"));
		});
		hint.prepend(copy);
		box.append(hint);
		box.addEventListener("click", () => {
			box?.remove();
			box = null;
		});
		document.body.append(box);
	}
	const line = document.createElement("div");
	line.dataset.ogError = "";
	line.textContent = text;
	line.style.cssText =
		"border-top:1px solid #fca5a5;padding-top:4px;margin-top:4px";
	box.append(line);
	while (box.childElementCount > MAX_SHOWN + 1) box.children[1]?.remove();
}

export function installErrorBanner(): void {
	if (typeof window === "undefined") return;
	notePage();
	// SvelteKit moves between pages with the History API.
	for (const method of ["pushState", "replaceState"] as const) {
		const original = history[method].bind(history);
		history[method] = (...args: Parameters<History["pushState"]>) => {
			original(...args);
			notePage();
		};
	}
	window.addEventListener("popstate", notePage);
	window.addEventListener("error", (event) => {
		showError("error", event.error ?? event.message);
	});
	window.addEventListener("unhandledrejection", (event) => {
		showError("promesa", event.reason);
	});
}
