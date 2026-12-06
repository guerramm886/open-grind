// The Baúl QR that Home Assistant shows ("Conectar un celular"):
// {"og":"baul","u":"http://host:port","k":"<hex key>"}. The key only lets a
// phone read the photos and videos; it is kept as `vault:<key>` in place of
// the add-on password.

export const VAULT_PREFIX = "vault:";

/** "server": Home Assistant (kept as the sync target). "phone": another
 *  phone on the same Wi-Fi showing its QR ("t":"cel"), for a one-time copy. */
export type VaultQr = { url: string; key: string; kind: "server" | "phone" };

export function parseVaultQr(text: string): VaultQr | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text.trim());
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object") return null;
	const { og, u, k, t } = raw as Record<string, unknown>;
	if (og !== "baul" || typeof u !== "string" || typeof k !== "string")
		return null;
	const url = u.trim().replace(/\/+$/, "");
	if (!/^https?:\/\/[^\s/]+$/i.test(url)) return null;
	if (!/^[0-9a-f]{16,128}$/i.test(k)) return null;
	return { url, key: k, kind: t === "cel" ? "phone" : "server" };
}

export function isVaultPassword(password: string): boolean {
	return password.startsWith(VAULT_PREFIX);
}
