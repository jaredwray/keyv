export type BenchmarkServer = { name: string; uri: string };

// A name goes into the log and the Markdown table. This pattern keeps a URI out of them.
const namePattern = /^\w[\w .-]{0,31}$/;

function isRespUri(uri: unknown): uri is string {
	return typeof uri === "string" && URL.canParse(uri) && /^rediss?:$/.test(new URL(uri).protocol);
}

// The messages do not quote a value, because a value can contain credentials.
function extraServers(json: string, names: Set<string>): BenchmarkServer[] {
	let entries: unknown;
	try {
		entries = JSON.parse(json);
	} catch {
		// The message of the parser can quote the input.
	}
	if (!Array.isArray(entries)) {
		throw new Error("BENCH_EXTRA_SERVERS must be a JSON array.");
	}
	return entries.map((entry: unknown, index) => {
		const { name, uri }: { name?: unknown; uri?: unknown } = Object(entry);
		const at = `BENCH_EXTRA_SERVERS[${index}]`;
		if (typeof name !== "string" || !namePattern.test(name)) {
			throw new Error(
				`${at}.name must start with a letter, digit, or underscore. It can have a maximum of 32 letters, digits, spaces, dots, underscores, and hyphens.`,
			);
		}
		if (names.has(name.toLowerCase())) {
			throw new Error(`${at}.name is the name of a different server.`);
		}
		if (!isRespUri(uri)) {
			throw new Error(`${at}.uri must be a redis:// or rediss:// URI.`);
		}
		names.add(name.toLowerCase());
		return { name, uri };
	});
}

export function benchmarkServers(env: NodeJS.ProcessEnv = process.env): BenchmarkServer[] {
	const defaults = [
		{ name: "Redis", uri: env.REDIS_URI ?? "redis://127.0.0.1:16379" },
		{ name: "Valkey", uri: env.VALKEY_URI ?? "redis://127.0.0.1:16370" },
		{ name: "KiviDB", uri: env.KIVIDB_URI ?? "redis://127.0.0.1:16381" },
	];
	const extraOnly = env.BENCH_EXTRA_ONLY || "false";
	if (extraOnly !== "true" && extraOnly !== "false") {
		throw new Error("BENCH_EXTRA_ONLY must be true or false.");
	}
	const extras = extraServers(
		env.BENCH_EXTRA_SERVERS || "[]",
		new Set(defaults.map(({ name }) => name.toLowerCase())),
	);
	if (extraOnly === "false") {
		return [...defaults, ...extras];
	}
	if (extras.length === 0) {
		throw new Error("BENCH_EXTRA_ONLY=true needs a minimum of one server in BENCH_EXTRA_SERVERS.");
	}
	return extras;
}
