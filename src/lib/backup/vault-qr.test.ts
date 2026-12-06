import { describe, expect, it } from "vitest";

import { isVaultPassword, parseVaultQr } from "./vault-qr";

const key = "0123456789abcdef0123456789abcdef0123456789abcdef";

describe("parseVaultQr", () => {
	it("reads the QR Home Assistant shows", () => {
		expect(
			parseVaultQr(
				JSON.stringify({ og: "baul", u: "http://192.168.3.150:8099/", k: key }),
			),
		).toEqual({
			url: "http://192.168.3.150:8099",
			key,
			kind: "server",
			urls: ["http://192.168.3.150:8099"],
		});
	});

	it("reads the QR another phone shows, with every address", () => {
		expect(
			parseVaultQr(
				JSON.stringify({
					og: "baul",
					t: "cel",
					u: "http://10.0.0.7:40123",
					a: ["http://192.168.43.1:40123", "nada", "http://10.0.0.7:40123"],
					k: key,
				}),
			),
		).toEqual({
			url: "http://10.0.0.7:40123",
			key,
			kind: "phone",
			urls: ["http://10.0.0.7:40123", "http://192.168.43.1:40123"],
		});
	});

	it("rejects anything else", () => {
		expect(parseVaultQr("https://example.com")).toBeNull();
		expect(parseVaultQr("{}")).toBeNull();
		expect(
			parseVaultQr(JSON.stringify({ og: "otro", u: "http://a:1", k: key })),
		).toBeNull();
		expect(
			parseVaultQr(JSON.stringify({ og: "baul", u: "ftp://a", k: key })),
		).toBeNull();
		expect(
			parseVaultQr(JSON.stringify({ og: "baul", u: "http://a/x", k: key })),
		).toBeNull();
		expect(
			parseVaultQr(JSON.stringify({ og: "baul", u: "http://a", k: "no hex!" })),
		).toBeNull();
	});
});

describe("isVaultPassword", () => {
	it("tells the vault key from the add-on password", () => {
		expect(isVaultPassword(`vault:${key}`)).toBe(true);
		expect(isVaultPassword("mi clave")).toBe(false);
	});
});
