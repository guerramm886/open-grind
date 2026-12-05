// In a production build Svelte reports a repeated key in a keyed {#each} only
// as "https://svelte.dev/e/each_key_duplicate": no key, no list. This rewrites
// that one line of Svelte's each block so the error says which key repeated,
// at which positions, in which part of the page, and what the item looks like.
// Runs only on the user's own screen (error banner); nothing is sent anywhere.

const TARGET = "e.each_key_duplicate('', '', '');";

const DETAILED = `{
	var __og_seen = new Map(), __og_dup = null;
	for (var __og_i = 0; __og_i < length; __og_i++) {
		var __og_k = get_key(array[__og_i], __og_i);
		if (__og_seen.has(__og_k)) { __og_dup = [__og_k, __og_seen.get(__og_k), __og_i]; break; }
		__og_seen.set(__og_k, __og_i);
	}
	var __og_where = [];
	try {
		var __og_p = anchor && (anchor.parentElement || (anchor.parentNode && anchor.parentNode.host));
		while (__og_p && __og_where.length < 5) {
			var __og_cls = typeof __og_p.className === "string" ? __og_p.className.trim().split(/\\s+/).slice(0, 3).join(".") : "";
			var __og_label = __og_p.getAttribute && (__og_p.getAttribute("aria-label") || __og_p.getAttribute("data-testid"));
			__og_where.push(__og_p.tagName.toLowerCase() + (__og_p.id ? "#" + __og_p.id : "") + (__og_cls ? "." + __og_cls : "") + (__og_label ? "[" + __og_label + "]" : ""));
			__og_p = __og_p.parentElement;
		}
	} catch (__og_e) {}
	var __og_item = "";
	try { __og_item = JSON.stringify(array[__og_dup ? __og_dup[2] : 0]).slice(0, 160); } catch (__og_e) {}
	throw new Error(
		"each_key_duplicate: clave repetida " +
		(__og_dup ? "\`" + String(__og_dup[0]) + "\` en las posiciones " + __og_dup[1] + " y " + __og_dup[2] : "?") +
		" de " + length +
		"\\nlista en: " + (__og_where.join(" < ") || "?") +
		"\\npágina: " + (typeof location !== "undefined" ? location.pathname : "?") +
		"\\nelemento: " + __og_item
	);
}`;

export function eachKeyDetails() {
	return {
		name: "open-grind-each-key-details",
		enforce: "pre",
		transform(code, id) {
			const path = id.replaceAll("\\", "/").split("?")[0];
			if (!path.endsWith("svelte/src/internal/client/dom/blocks/each.js"))
				return null;
			if (!code.includes(TARGET)) {
				this.warn(
					"each_key_duplicate line not found; Svelte changed, details not added",
				);
				return null;
			}
			return { code: code.replace(TARGET, DETAILED), map: null };
		},
	};
}
