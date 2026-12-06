// The Baúl QR that Home Assistant shows ("Conectar un celular"):
// {"og":"baul","u":"http://host:port","k":"<hex key>"}. The key only lets a
// phone read the photos and videos; it is kept as `vault:<key>` in place of
// the add-on password.

export const VAULT_PREFIX = "vault:";

/** "server": Home Assistant (kept as the sync target). "phone": another
 *  phone on the same Wi-Fi showing its QR ("t":"cel"), for a one-time copy. */
export type VaultQr = {
	url: string;
	key: string;
	kind: "server" | "phone";
	/** Every address to try, `url` first (a phone may have several). */
	urls: string[];
};

function cleanUrl(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const url = value.trim().replace(/\/+$/, "");
	return /^https?:\/\/[^\s/]+$/i.test(url) ? url : null;
}

export function parseVaultQr(text: string): VaultQr | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text.trim());
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object") return null;
	const { og, u, k, t, a } = raw as Record<string, unknown>;
	if (og !== "baul" || typeof k !== "string") return null;
	const url = cleanUrl(u);
	if (url === null) return null;
	if (!/^[0-9a-f]{16,128}$/i.test(k)) return null;
	const urls = [url];
	if (Array.isArray(a))
		for (const extra of a.slice(0, 5)) {
			const clean = cleanUrl(extra);
			if (clean !== null && !urls.includes(clean)) urls.push(clean);
		}
	return { url, key: k, kind: t === "cel" ? "phone" : "server", urls };
}

export function isVaultPassword(password: string): boolean {
	return password.startsWith(VAULT_PREFIX);
}
