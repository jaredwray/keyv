import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient } from "@redis/client";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { benchmarkServers } from "../benchmark/servers.js";

function runScript(name: string, env: NodeJS.ProcessEnv) {
	const script = fileURLToPath(new URL(`../benchmark/${name}`, import.meta.url));
	return spawnSync(process.execPath, ["--import", "tsx", script], {
		encoding: "utf8",
		env: { ...process.env, ...env },
		timeout: 20_000,
	});
}

test("the default benchmark network is private and its services publish no host ports", () => {
	const file = new URL("../../../scripts/docker-compose-redis-benchmark.yaml", import.meta.url);
	const stack = load(readFileSync(file, "utf8")) as {
		networks?: Record<string, { internal?: boolean; driver_opts?: Record<string, string> }>;
		services: Record<
			string,
			{
				image?: string;
				build?: { dockerfile_inline: string };
				ports?: unknown[];
				networks?: string[] | Record<string, unknown>;
				network_mode?: string;
			}
		>;
	};
	for (const [name, service] of Object.entries(stack.services)) {
		expect(service.ports ?? [], name).toEqual([]);
		expect(service.network_mode, name).toBeUndefined();
		const networks = service.networks ?? ["default"];
		for (const network of Array.isArray(networks) ? networks : Object.keys(networks)) {
			expect(stack.networks?.[network], name).toMatchObject({
				internal: true,
				driver_opts: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
			});
		}
		const images = service.image
			? [service.image]
			: Array.from(
					service.build?.dockerfile_inline.matchAll(/^\s*FROM\s+(\S+)/gim) ?? [],
					(match) => match[1],
				);
		expect(images.length, name).toBeGreaterThan(0);
		for (const image of images) {
			expect(image, name).toMatch(/@sha256:[a-f0-9]{64}$/);
		}
	}
});

test.each([
	{
		server: "a default server",
		name: "Redis",
		env: (uri: string) => ({ REDIS_URI: uri, VALKEY_URI: uri, KIVIDB_URI: uri }),
	},
	{
		server: "a custom server",
		name: "Custom",
		env: (uri: string) => ({
			BENCH_EXTRA_SERVERS: JSON.stringify([{ name: "Custom", uri }]),
			BENCH_EXTRA_ONLY: "true",
		}),
	},
])(
	"the benchmark rejects a read-only account on $server and omits its credentials from the report",
	async ({ name, env }) => {
		const url = new URL(process.env.REDIS_URI ?? "redis://localhost:6379");
		const admin = createClient({ url: url.href });
		const user = `benchmark-${randomUUID()}`;
		const password = randomUUID();
		await admin.connect();
		try {
			await admin.aclSetUser(user, [
				"on",
				`>${password}`,
				"~keyv-bench*",
				"+@read",
				"+@connection",
			]);
			url.username = user;
			url.password = password;
			const result = runScript("combined.ts", env(url.href));
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			// The first server in the list fails, so this name also shows which servers the run used.
			expect(result.stderr).toContain(`${name} failed at 48 connections during preload.`);
			const output = result.stdout + result.stderr;
			expect(output).not.toContain(user);
			expect(output).not.toContain(password);
		} finally {
			try {
				await admin.aclDelUser(user);
			} finally {
				await admin.close();
			}
		}
	},
	30_000,
);

const defaultServers = [
	{ name: "Redis", uri: "redis://127.0.0.1:16379" },
	{ name: "Valkey", uri: "redis://127.0.0.1:16370" },
	{ name: "KiviDB", uri: "redis://127.0.0.1:16381" },
];
const customServers = [
	{ name: "Custom 1", uri: "redis://user:secret@localhost:6382" },
	{ name: "custom_2.0-tls", uri: "rediss://localhost:6383/1" },
];

test.each([
	{},
	{ BENCH_EXTRA_SERVERS: "", BENCH_EXTRA_ONLY: "" },
	{ BENCH_EXTRA_SERVERS: "[]", BENCH_EXTRA_ONLY: "false" },
])("the benchmark uses only the default servers for %j", (env) => {
	expect(benchmarkServers(env)).toEqual(defaultServers);
});

test("the benchmark reads the default server URIs from the environment", () => {
	const env = {
		REDIS_URI: "redis://redis:6379",
		VALKEY_URI: "redis://valkey:6379",
		KIVIDB_URI: "redis://kividb:6379",
	};
	expect(benchmarkServers(env)).toEqual([
		{ name: "Redis", uri: env.REDIS_URI },
		{ name: "Valkey", uri: env.VALKEY_URI },
		{ name: "KiviDB", uri: env.KIVIDB_URI },
	]);
});

test("the benchmark runs the custom servers after the default servers", () => {
	const env = { BENCH_EXTRA_SERVERS: JSON.stringify(customServers) };
	expect(benchmarkServers(env)).toEqual([...defaultServers, ...customServers]);
});

test("the benchmark runs only the custom servers when BENCH_EXTRA_ONLY is true", () => {
	const env = { BENCH_EXTRA_SERVERS: JSON.stringify(customServers), BENCH_EXTRA_ONLY: "true" };
	expect(benchmarkServers(env)).toEqual(customServers);
});

const nameRule =
	"must start with a letter, digit, or underscore. It can have a maximum of 32 letters, digits, spaces, dots, underscores, and hyphens.";
const uriRule = "must be a redis:// or rediss:// URI.";
const secretUri = "redis://user:secret@localhost:6382";

// Each message is an exact match, so a message cannot quote a value that contains credentials.
test.each([
	["JSON that is not complete", `[{"name":"Custom","uri":"${secretUri}"`, " must be a JSON array."],
	["a JSON object", { name: "Custom", uri: secretUri }, " must be a JSON array."],
	["an entry that is not an object", [null], `[0].name ${nameRule}`],
	["an entry without a name", [{ uri: secretUri }], `[0].name ${nameRule}`],
	["a name that is not a string", [{ name: 1, uri: secretUri }], `[0].name ${nameRule}`],
	["an empty name", [{ name: "", uri: secretUri }], `[0].name ${nameRule}`],
	["a URI as the name", [{ name: secretUri, uri: secretUri }], `[0].name ${nameRule}`],
	["a table separator in the name", [{ name: "A | B", uri: secretUri }], `[0].name ${nameRule}`],
	["a name of 33 characters", [{ name: "a".repeat(33), uri: secretUri }], `[0].name ${nameRule}`],
	[
		"the name of a default server",
		[{ name: "redis", uri: secretUri }],
		"[0].name is the name of a different server.",
	],
	[
		"the same name for two custom servers",
		[
			{ name: "Custom", uri: secretUri },
			{ name: "CUSTOM", uri: secretUri },
		],
		"[1].name is the name of a different server.",
	],
	["an entry without a URI", [{ name: "Custom" }], `[0].uri ${uriRule}`],
	["a URI that is not a string", [{ name: "Custom", uri: 6382 }], `[0].uri ${uriRule}`],
	["a URI without a scheme", [{ name: "Custom", uri: "//user:secret@host" }], `[0].uri ${uriRule}`],
	[
		"a URI with a different scheme",
		[{ name: "Custom", uri: "http://user:secret@host" }],
		`[0].uri ${uriRule}`,
	],
])("the benchmark rejects %s in BENCH_EXTRA_SERVERS", (_case, servers, message) => {
	const env = {
		BENCH_EXTRA_SERVERS: typeof servers === "string" ? servers : JSON.stringify(servers),
	};
	expect(() => benchmarkServers(env)).toThrow(new Error(`BENCH_EXTRA_SERVERS${message}`));
});

test.each([
	[{ BENCH_EXTRA_ONLY: "1" }, "BENCH_EXTRA_ONLY must be true or false."],
	[
		{ BENCH_EXTRA_ONLY: "true" },
		"BENCH_EXTRA_ONLY=true needs a minimum of one server in BENCH_EXTRA_SERVERS.",
	],
	[
		{ BENCH_EXTRA_ONLY: "true", BENCH_EXTRA_SERVERS: "[]" },
		"BENCH_EXTRA_ONLY=true needs a minimum of one server in BENCH_EXTRA_SERVERS.",
	],
])("the benchmark rejects %j", (env, message) => {
	expect(() => benchmarkServers(env)).toThrow(new Error(message));
});

test("the benchmark stops before the first run and omits the credentials when BENCH_EXTRA_SERVERS is incorrect", () => {
	// The JSON parser quotes the 10 characters at the error position in its message.
	const result = runScript("combined.ts", { BENCH_EXTRA_SERVERS: "//secret@h" });
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("BENCH_EXTRA_SERVERS must be a JSON array.");
	expect(result.stdout).toBe("");
	expect(result.stderr).not.toContain("secret");
});

test("the README update stops when a custom server is set", () => {
	const readme = new URL("../README.md", import.meta.url);
	const before = readFileSync(readme, "utf8");
	// Without the stop, the closed port makes the run fail with a different message.
	const closed = "redis://127.0.0.1:1";
	const result = runScript("readme.ts", {
		REDIS_URI: closed,
		VALKEY_URI: closed,
		KIVIDB_URI: closed,
		BENCH_EXTRA_SERVERS: JSON.stringify([{ name: "Custom", uri: closed }]),
	});
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("Unset BENCH_EXTRA_SERVERS and BENCH_EXTRA_ONLY");
	expect(readFileSync(readme, "utf8")).toBe(before);
});
