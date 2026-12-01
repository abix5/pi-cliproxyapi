import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Input, matchesKey } from "@earendil-works/pi-tui";
import { CONFIG_PATH, resolveConfigValue, type ProxyConfig } from "../config.ts";
import { testCatalogue } from "../fetch-models.ts";
import { takeSlice } from "./shell.ts";
import { heading } from "./models-rows.ts";
import type { Theme } from "../ui-picker/types.ts";
import type { HubView } from "./types.ts";

const fields = [
	"Endpoint",
	"API key",
	"Provider prefix",
	"Refresh (min)",
	"Usage key",
] as const;
const hints = [
	"Use the proxy base URL, including /v1.",
	"Use a literal key, $ENV, !command or existing file path.",
	"Use a short slug: letters, digits and dashes.",
	"Enter whole minutes; 0 turns automatic refresh off.",
	"Optional legacy sidecar key: literal, $ENV, !command or file.",
];
function values(cfg: ProxyConfig) {
	return [
		cfg.proxy.endpoint,
		cfg.proxy.apiKey,
		cfg.proxy.providerPrefix ?? "",
		String(cfg.refreshIntervalMinutes),
		cfg.proxy.usageKey ?? "",
	];
}
function fieldError(i: number, s: string) {
	if (i === 2 && !s && existsSync(CONFIG_PATH)) return ""; // Existing groups default to bare names.
	if (!s && i !== 4) return `${fields[i]} is required.`;
	if (i === 0) {
		try {
			const url = new URL(s);
			if (
				!["http:", "https:"].includes(url.protocol) ||
				url.username ||
				url.password ||
				url.search ||
				url.hash
			)
				return "Use an HTTP(S) base URL without credentials, query or fragment.";
			if (!url.pathname.endsWith("/v1")) return "Endpoint must end in /v1.";
		} catch {
			return "Enter a valid http(s) URL ending in /v1.";
		}
	}
	if (i === 2 && !/^[a-z0-9][a-z0-9-]*$/i.test(s))
		return "Use letters, digits and dashes only.";
	if (
		i === 3 &&
		(!/^\d+$/.test(s) || Number(s) > Math.floor(2147483647 / 60000))
	)
		return "Enter whole minutes from 0 to 35791.";
	return "";
}
export function settingsError(
	cfg: ProxyConfig,
	key = resolveConfigValue(cfg.proxy.apiKey),
) {
	return (
		values(cfg)
			.map((v, i) => fieldError(i, v))
			.find(Boolean) || (!key ? "API key does not resolve." : "")
	);
}
function keyExpression(s: string) {
	const path = s.startsWith("~/") ? join(homedir(), s.slice(2)) : s;
	return path.startsWith("/") && existsSync(path)
		? `!cat '${path.replaceAll("'", "'\\''")}'`
		: s;
}
export function settingsView(
	cfg: ProxyConfig,
	firstRun: () => boolean,
	changed: () => void,
	theme: Theme = { fg: (_, s) => s, bold: (s) => s },
): HubView & { invalidateTest(): void } {
	let row = 0,
		input: Input | undefined,
		error = "",
		result = "",
		generation = 0;
	const invalidateTest = () => {
		generation++;
		result = "";
	};
	const edit = () => {
		input = new Input();
		input.focused = true;
		const existing = values(cfg)[row]!;
		// Invalid legacy URLs can contain credentials. Replace, never echo them.
		input.setValue(row === 0 && fieldError(0, existing) ? "" : existing);
		error = "";
	};
	const keep = () => {
		const s = input!.getValue().trim();
		error = fieldError(row, s);
		if (error) return;
		switch (row) {
			case 0:
				cfg.proxy.endpoint = s;
				break;
			case 1:
				cfg.proxy.apiKey = keyExpression(s);
				break;
			case 2:
				cfg.proxy.providerPrefix = s;
				break;
			case 3:
				cfg.refreshIntervalMinutes = Number(s);
				break;
			case 4:
				if (s) cfg.proxy.usageKey = keyExpression(s);
				else delete cfg.proxy.usageKey;
				break;
		}
		input = undefined;
		invalidateTest();
		changed();
	};
	const test = async () => {
		const id = ++generation;
		const endpointError = fieldError(0, cfg.proxy.endpoint);
		const key = resolveConfigValue(cfg.proxy.apiKey);
		if (endpointError || !key) {
			result = `✗ ${endpointError || "Check the API key."}`;
			return true;
		}
		result = "testing draft connection…";
		changed();
		const answer = await testCatalogue(cfg, key);
		if (id === generation) result = answer;
		return true;
	};
	return {
		id: "settings",
		label: "Settings",
		invalidateTest,
		inputActive: () => !!input,
		render(w, h) {
			const first = firstRun(),
				label = fields[row]!;
			if (input) {
				const secret = row === 1 || row === 4 || (row === 0 && !!fieldError(0, input.getValue()));
				const val = secret
					? (input.getValue() ? "••••••••" : "") + "█"
					: input.render(Math.max(8, w - 24))[0]!.replace(/^> /, "");
				return takeSlice(
					[
						` Edit ${label.toLowerCase()}`,
						`   ${label}   ${val}`,
						error ? `   ✗ ${error}` : "",
						error ? "" : `   ${hints[row]}`,
						error
							? `   ${row === 0 ? "Add /v1, then press Enter. Your saved endpoint is untouched." : hints[row]}`
							: "",
						error
							? ""
							: "   Enter keeps the value in the draft; Esc leaves it untouched.",
					],
					0,
					h,
				);
			}
			const v = values(cfg);
			const rows = [
				heading(
					theme,
					first
						? "Start here ── connect Pi to your proxy"
						: "Connection ── edit here; s saves and applies the whole draft",
					w,
				),
				...fields.map((f, i) => {
					const raw = v[i];
					const value =
						i === 0 && raw && fieldError(0, raw)
							? "invalid endpoint · e replaces it"
						: i === 1 || i === 4
							? raw
								? "configured · masked"
								: i === 4
									? "not set · optional legacy sidecar"
									: "not set · required"
							: i === 3 && raw === "0"
								? "0 · automatic refresh off"
								: i === 2 && !raw && existsSync(CONFIG_PATH)
								? "no prefix · default"
								: raw || "not set · required";
					return ` ${i === row ? theme.fg("accent", "❯") : " "} ${f.padEnd(15)}  ${value}`;
				}),
				"",
			];
			if (first && !result)
				rows.push(
					"   1. Enter the endpoint, API key and a prefix for custom providers.",
					"   2. Test the connection (t), then save (s).",
					"   3. Open 1 Models for models and rules, 2 Aliases for aliases.",
				);
			else
				rows.push(
					` Test connection    ${result || "t checks the draft endpoint and key"}`,
				);
			return [
				...takeSlice(rows, 0, h - 3),
				heading(theme, "Selected", w),
				result
					? " Test used draft settings. Pi still uses your saved connection."
					: ` ${row === 0 ? (first ? "Endpoint · e edits the URL; include /v1." : "Endpoint · base URL ending in /v1") : hints[row]}`,
				result
					? " s saves and applies; t repeats the test."
					: first
						? " Nothing has been written yet."
						: " e edits this field; other tabs keep their drafts",
			];
		},
		handleInput(k) {
			if (input) {
				if (matchesKey(k, "escape")) input = undefined;
				else if (matchesKey(k, "enter")) keep();
				else if (matchesKey(k, "ctrl+u")) input.setValue("");
				else if (!matchesKey(k, "tab") && !matchesKey(k, "shift+tab")) {
					error = "";
					input.handleInput(k);
				}
				return true;
			}
			if (matchesKey(k, "t")) return test();
			if (matchesKey(k, "e") || matchesKey(k, "enter")) edit();
			else if (matchesKey(k, "down")) row = Math.min(4, row + 1);
			else if (matchesKey(k, "up")) row = Math.max(0, row - 1);
			else if (matchesKey(k, "home") || matchesKey(k, "pageUp")) row = 0;
			else if (matchesKey(k, "end") || matchesKey(k, "pageDown")) row = 4;
			else return false;
			return true;
		},
		hints: () =>
			(input
				? [
						["enter", "keep field"],
						["esc", "cancel"],
					]
				: [
						["e", "edit"],
						["t", "test"],
					]
			).map(([key, label], priority) => ({
				key: key!,
				label: label!,
				priority,
			})),
		help: () => ({ keys: ["e edit", "t test"], legend: "" }),
	};
}
