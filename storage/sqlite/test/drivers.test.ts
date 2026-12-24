import { fileURLToPath } from "node:url";
import { faker } from "@faker-js/faker";
import BetterSqlite3 from "better-sqlite3";
import { build } from "esbuild";
import { describe, expect, test, vi } from "vitest";
import { resolveDriver } from "../src/drivers/index.js";
import type { SqliteDriver } from "../src/drivers/types.js";
import KeyvSqlite, {
	createSqlite3Driver,
	type Sqlite3DatabaseLike,
	type Sqlite3ModuleLike,
} from "../src/index.js";

// Callback-style sqlite3 stand-in backed by better-sqlite3. The real `sqlite3`
// package is unmaintained and does not build on Node 26, so the driver is
// exercised against this Sqlite3ModuleLike-conforming module instead.
type Sqlite3TestModule = Sqlite3ModuleLike & { verbose(): Sqlite3TestModule };

function createSqlite3TestModule(): Sqlite3TestModule {
	class Database implements Sqlite3DatabaseLike {
		private readonly db: InstanceType<typeof BetterSqlite3>;

		constructor(filename: string, callback?: (err: Error | null) => void) {
			this.db = new BetterSqlite3(filename);
			queueMicrotask(() => callback?.(null));
		}

		all(
			sql: string,
			params: unknown[],
			callback: (err: Error | null, rows: unknown[]) => void,
		): void {
			try {
				callback(null, this.db.prepare(sql).all(...(params as never[])));
			} catch (error) {
				callback(error as Error, []);
			}
		}

		run(sql: string, params: unknown[], callback: (err: Error | null) => void): void {
			try {
				this.db.prepare(sql).run(...(params as never[]));
				callback(null);
			} catch (error) {
				callback(error as Error);
			}
		}

		exec(sql: string, callback?: (err: Error | null) => void): void {
			try {
				this.db.exec(sql);
				callback?.(null);
			} catch (error) {
				callback?.(error as Error);
			}
		}

		configure(_option: string, value: number): void {
			this.db.pragma(`busy_timeout = ${value}`);
		}

		close(callback?: (err: Error | null) => void): void {
			try {
				this.db.close();
				callback?.(null);
			} catch (error) {
				callback?.(error as Error);
			}
		}
	}

	const module: Sqlite3TestModule = {
		Database,
		verbose: () => module,
	};
	return module;
}

const sqlite3 = createSqlite3TestModule();

describe("driver selection", () => {
	test("should expose driverName after ready", async () => {
		const store = new KeyvSqlite("sqlite://:memory:");
		await store.ready;
		expect(store.driverName).toEqual(expect.any(String));
		await store.disconnect();
	});

	test("should resolve the ready promise without error", async () => {
		const store = new KeyvSqlite("sqlite://:memory:");
		await expect(store.ready).resolves.toBeUndefined();
		await store.disconnect();
	});

	test("should auto-detect a built-in driver by default", async () => {
		const store = new KeyvSqlite("sqlite://:memory:");
		const key = faker.string.uuid();
		const val = faker.lorem.word();
		await store.set(key, val);
		expect(await store.get(key)).toBe(val);
		await store.disconnect();
	});

	test("should accept explicit driver: 'better-sqlite3'", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
		});
		const key = faker.string.uuid();
		const val = faker.lorem.word();
		await store.set(key, val);
		expect(await store.get(key)).toBe(val);
		await store.disconnect();
	});

	test("should accept explicit driver: 'node:sqlite'", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "node:sqlite",
		});
		await store.ready;
		expect(store.driverName).toBe("node:sqlite");
		const key = faker.string.uuid();
		const val = faker.lorem.word();
		await store.set(key, val);
		expect(await store.get(key)).toBe(val);
		expect(await store.has(key)).toBe(true);
		expect(await store.delete(key)).toBe(true);
		expect(await store.get(key)).toBeUndefined();
		await store.disconnect();
	});

	test("should throw for invalid driver name", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			// @ts-expect-error testing invalid driver
			driver: "nonexistent-driver",
		});
		await expect(store.get(faker.string.uuid())).rejects.toThrow(/Failed to load SQLite driver/);
	});

	test("should fail to load the bun:sqlite driver outside the Bun runtime", async () => {
		await expect(resolveDriver("bun:sqlite")).rejects.toThrow(
			/Failed to load SQLite driver "bun:sqlite"/,
		);
	});

	test("should bundle for Node.js with esbuild without marking bun:sqlite as external", async () => {
		const result = await build({
			entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
			bundle: true,
			platform: "node",
			format: "esm",
			write: false,
			logLevel: "silent",
		});
		// The import stays in the bundle, so the driver still loads in the Bun runtime
		expect(result.outputFiles[0].text).toContain('import("bun:sqlite")');
	});

	test("should accept a custom SqliteDriver object", async () => {
		const Database = (await import("better-sqlite3")).default;
		const customDriver: SqliteDriver = {
			name: "better-sqlite3",
			async connect(options) {
				const db = new Database(options.filename);
				return {
					async query(sql, ...params) {
						const safeParams = params.map((p) =>
							p !== null && typeof p === "object" ? JSON.stringify(p) : p,
						);
						const trimmed = sql.trimStart().toUpperCase();
						if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA")) {
							return db.prepare(sql).all(...safeParams);
						}

						db.prepare(sql).run(...safeParams);
						return [];
					},
					async close() {
						db.close();
					},
				};
			},
		};

		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: customDriver,
		});
		const customKey = faker.string.uuid();
		const customVal = faker.lorem.word();
		await store.set(customKey, customVal);
		expect(await store.get(customKey)).toBe(customVal);
		await store.disconnect();
	});
});

describe("better-sqlite3 driver operations", () => {
	test("should get, set, delete, and check keys", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
		});
		const keyA = faker.string.uuid();
		const keyB = faker.string.uuid();
		const valA = faker.lorem.word();
		const valB = faker.lorem.word();
		await store.set(keyA, valA);
		await store.set(keyB, valB);
		expect(await store.get(keyA)).toBe(valA);
		expect(await store.has(keyA)).toBe(true);
		expect(await store.has(faker.string.uuid())).toBe(false);
		expect(await store.delete(keyA)).toBe(true);
		expect(await store.get(keyA)).toBeUndefined();
		await store.disconnect();
	});

	test("should getMany, setMany, deleteMany, and hasMany values", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
		});
		const keyX = faker.string.uuid();
		const keyY = faker.string.uuid();
		const keyZ = faker.string.uuid();
		const valX = faker.lorem.word();
		const valY = faker.lorem.word();
		const valZ = faker.lorem.word();
		const missingKey = faker.string.uuid();
		await store.setMany([
			{ key: keyX, value: valX },
			{ key: keyY, value: valY },
			{ key: keyZ, value: valZ },
		]);
		const values = await store.getMany([keyX, keyY, keyZ, missingKey]);
		expect(values).toEqual([valX, valY, valZ, undefined]);
		expect(await store.hasMany([keyX, missingKey])).toEqual([true, false]);
		expect(await store.deleteMany([keyX, keyY])).toEqual([true, true]);
		expect(await store.get(keyX)).toBeUndefined();
		await store.disconnect();
	});

	test("should clear stored values", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
		});
		const key = faker.string.uuid();
		await store.set(key, faker.lorem.word());
		await store.clear();
		expect(await store.get(key)).toBeUndefined();
		await store.disconnect();
	});

	test("should iterate stored values", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
		});
		await store.set(faker.string.uuid(), faker.lorem.word());
		await store.set(faker.string.uuid(), faker.lorem.word());
		const entries: Array<[string, string]> = [];
		for await (const entry of store.iterator()) {
			entries.push(entry as [string, string]);
		}

		expect(entries.length).toBe(2);
		await store.disconnect();
	});

	test("should enable WAL mode on a file-based database", async () => {
		const fs = await import("node:fs");
		const dbPath = "test/testdb-wal-driver.sqlite";
		try {
			fs.unlinkSync(dbPath);
		} catch {}

		const store = new KeyvSqlite({
			uri: `sqlite://${dbPath}`,
			driver: "better-sqlite3",
			wal: true,
		});
		const walKey = faker.string.uuid();
		const walVal = faker.lorem.word();
		await store.set(walKey, walVal);
		expect(await store.get(walKey)).toBe(walVal);
		await store.disconnect();

		try {
			fs.unlinkSync(dbPath);
			fs.unlinkSync(`${dbPath}-wal`);
			fs.unlinkSync(`${dbPath}-shm`);
		} catch {}
	});

	test("should log a warning when WAL is requested for an in-memory database", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
			wal: true,
		});
		await store.set(faker.string.uuid(), faker.lorem.word());
		expect(warnSpy).toHaveBeenCalledWith(
			"@keyv/sqlite: WAL mode is not supported for in-memory databases. The wal option will be ignored.",
		);
		warnSpy.mockRestore();
		await store.disconnect();
	});

	test("should accept the busyTimeout option", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: "better-sqlite3",
			busyTimeout: 5000,
		});
		const btKey = faker.string.uuid();
		const btVal = faker.lorem.word();
		await store.set(btKey, btVal);
		expect(await store.get(btKey)).toBe(btVal);
		await store.disconnect();
	});
});

describe("sqlite3 helper driver", () => {
	test("should set and get values on an in-memory database", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
		});
		const key = faker.string.uuid();
		const val = faker.lorem.word();
		await store.set(key, val);
		expect(await store.get(key)).toBe(val);
		await store.disconnect();
	});

	test("should report the sqlite3 helper driver name as custom", () => {
		const driver = createSqlite3Driver(sqlite3);
		expect(driver.name).toBe("custom");
	});

	test("should get, set, delete, and check keys", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
		});
		const keyA = faker.string.uuid();
		const keyB = faker.string.uuid();
		const valA = faker.lorem.word();
		const valB = faker.lorem.word();
		await store.set(keyA, valA);
		await store.set(keyB, valB);
		expect(await store.get(keyA)).toBe(valA);
		expect(await store.has(keyA)).toBe(true);
		expect(await store.has(faker.string.uuid())).toBe(false);
		expect(await store.delete(keyA)).toBe(true);
		expect(await store.get(keyA)).toBeUndefined();
		await store.disconnect();
	});

	test("should getMany, setMany, deleteMany, and hasMany values", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
		});
		const keyX = faker.string.uuid();
		const keyY = faker.string.uuid();
		const keyZ = faker.string.uuid();
		const valX = faker.lorem.word();
		const valY = faker.lorem.word();
		const valZ = faker.lorem.word();
		const missingKey = faker.string.uuid();
		await store.setMany([
			{ key: keyX, value: valX },
			{ key: keyY, value: valY },
			{ key: keyZ, value: valZ },
		]);
		const values = await store.getMany([keyX, keyY, keyZ, missingKey]);
		expect(values).toEqual([valX, valY, valZ, undefined]);
		expect(await store.hasMany([keyX, missingKey])).toEqual([true, false]);
		expect(await store.deleteMany([keyX, keyY])).toEqual([true, true]);
		expect(await store.get(keyX)).toBeUndefined();
		await store.disconnect();
	});

	test("should clear stored values", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
		});
		const key = faker.string.uuid();
		await store.set(key, faker.lorem.word());
		await store.clear();
		expect(await store.get(key)).toBeUndefined();
		await store.disconnect();
	});

	test("should iterate stored values", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
		});
		await store.set(faker.string.uuid(), faker.lorem.word());
		await store.set(faker.string.uuid(), faker.lorem.word());
		const entries: Array<[string, string]> = [];
		for await (const entry of store.iterator()) {
			entries.push(entry as [string, string]);
		}

		expect(entries.length).toBe(2);
		await store.disconnect();
	});

	test("should enable WAL mode on a file-based database", async () => {
		const fs = await import("node:fs");
		const dbPath = "test/testdb-wal-sqlite3.sqlite";
		try {
			fs.unlinkSync(dbPath);
		} catch {}

		const store = new KeyvSqlite({
			uri: `sqlite://${dbPath}`,
			driver: createSqlite3Driver(sqlite3),
			wal: true,
		});
		const walKey = faker.string.uuid();
		const walVal = faker.lorem.word();
		await store.set(walKey, walVal);
		expect(await store.get(walKey)).toBe(walVal);
		await store.disconnect();

		try {
			fs.unlinkSync(dbPath);
			fs.unlinkSync(`${dbPath}-wal`);
			fs.unlinkSync(`${dbPath}-shm`);
		} catch {}
	});

	test("should log a warning when WAL is requested for an in-memory database", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
			wal: true,
		});
		await store.set(faker.string.uuid(), faker.lorem.word());
		expect(warnSpy).toHaveBeenCalledWith(
			"@keyv/sqlite: WAL mode is not supported for in-memory databases. The wal option will be ignored.",
		);
		warnSpy.mockRestore();
		await store.disconnect();
	});

	test("should accept the busyTimeout option", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
			busyTimeout: 5000,
		});
		const btKey = faker.string.uuid();
		const btVal = faker.lorem.word();
		await store.set(btKey, btVal);
		expect(await store.get(btKey)).toBe(btVal);
		await store.disconnect();
	});

	test("should work with sqlite3.verbose()", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3.verbose()),
		});
		const key = faker.string.uuid();
		const val = faker.lorem.word();
		await store.set(key, val);
		expect(await store.get(key)).toBe(val);
		await store.disconnect();
	});

	test("should continue serving queries after a statement error", async () => {
		const store = new KeyvSqlite({
			uri: "sqlite://:memory:",
			driver: createSqlite3Driver(sqlite3),
		});
		const key = faker.string.uuid();
		const val = faker.lorem.word();
		await store.set(key, val);
		await expect(store.query("THIS IS NOT SQL")).rejects.toThrow();
		expect(await store.get(key)).toBe(val);
		const nextKey = faker.string.uuid();
		const nextVal = faker.lorem.word();
		await store.set(nextKey, nextVal);
		expect(await store.get(nextKey)).toBe(nextVal);
		await store.disconnect();
	});
});
