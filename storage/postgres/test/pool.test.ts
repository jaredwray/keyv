import { Buffer } from "node:buffer";
import tls from "node:tls";
import { describe, expect, test } from "vitest";
import { createPoolManager, endPool, pool, releasePool } from "../src/pool.js";

describe("pool manager", () => {
	test("endPool is a no-op when no pool exists", async () => {
		const manager = createPoolManager();
		await manager.endPool("postgresql://localhost:5432");
	});

	test("reuses a pool until the last reference is released", async () => {
		const manager = createPoolManager();
		const uri = "postgresql://localhost:5432";
		const first = manager.getPool(uri);
		const second = manager.getPool(uri);
		expect(first).toBe(second);
		await manager.endPool(uri);
		const stillOpen = manager.getPool(uri);
		expect(stillOpen).toBe(first);
		await manager.endPool(uri);
		await manager.endPool(uri);
	});

	test("treats option key order as the same pool", async () => {
		const manager = createPoolManager();
		const uri = "postgresql://localhost:5432";
		const first = manager.getPool(uri, { max: 2, idleTimeoutMillis: 1000 });
		const second = manager.getPool(uri, { idleTimeoutMillis: 1000, max: 2 });
		expect(first).toBe(second);
		await manager.endAllPools();
	});

	test("releasePool releases the pool it is given until the last reference", async () => {
		const manager = createPoolManager();
		const uri = "postgresql://localhost:5432";
		const pool = manager.getPool(uri, { max: 2 });
		manager.getPool(uri, { max: 2 });
		await manager.releasePool(pool);
		expect(pool.ended).toBe(false);
		await manager.releasePool(pool);
		expect(pool.ended).toBe(true);
		await manager.releasePool(pool);
		expect(manager.getPool(uri, { max: 2 })).not.toBe(pool);
		await manager.endAllPools();
	});

	test("the shared pool exports take and release references", async () => {
		const uri = "postgresql://localhost:5432/shared-pool-exports";
		const first = pool(uri);
		const second = pool(uri);
		expect(second).toBe(first);
		await endPool(uri);
		expect(first.ended).toBe(false);
		await releasePool(second);
		expect(first.ended).toBe(true);
	});

	test("endAllPools closes remaining pools and can be called when empty", async () => {
		const manager = createPoolManager();
		manager.getPool("postgresql://localhost:5432");
		await manager.endAllPools();
		await manager.endAllPools();
	});

	test("does not share pools when options contain functions or native TLS objects, and still closes them on release", async () => {
		const manager = createPoolManager();
		const uri = "postgresql://localhost:5432";

		const dynamicA = manager.getPool(uri, { password: async () => "secret-a" });
		const dynamicB = manager.getPool(uri, { password: async () => "secret-b" });
		const plain = manager.getPool(uri, {});
		expect(dynamicA).not.toBe(dynamicB);
		expect(dynamicA).not.toBe(plain);

		const tlsVerified = manager.getPool(uri, {
			ssl: { rejectUnauthorized: true, checkServerIdentity: () => undefined },
		});
		const tlsDefault = manager.getPool(uri, { ssl: { rejectUnauthorized: true } });
		expect(tlsVerified).not.toBe(tlsDefault);

		const ctxA = manager.getPool(uri, { ssl: { secureContext: tls.createSecureContext() } });
		const ctxB = manager.getPool(uri, { ssl: { secureContext: tls.createSecureContext() } });
		expect(ctxA).not.toBe(ctxB);

		const nonFinite = manager.getPool(uri, { max: Number.NaN });
		const nonFinite2 = manager.getPool(uri, { max: Number.NaN });
		expect(nonFinite).not.toBe(nonFinite2);

		const withSymbol = { [Symbol("custom")]: 1 };
		const symPoolA = manager.getPool(uri, withSymbol as never);
		const symPoolB = manager.getPool(uri, withSymbol as never);
		expect(symPoolA).not.toBe(symPoolB);

		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const circA = manager.getPool(uri, circular as never);
		const circB = manager.getPool(uri, circular as never);
		expect(circA).not.toBe(circB);

		const arrWithFn = manager.getPool(uri, { ssl: { ca: [() => "a"] } } as never);
		const arrWithFn2 = manager.getPool(uri, { ssl: { ca: [() => "b"] } } as never);
		expect(arrWithFn).not.toBe(arrWithFn2);

		// releasePool and endAllPools still close uncached pools cleanly, and endPool is a safe no-op.
		await manager.endPool(uri, { password: async () => "secret-a" });
		expect(dynamicA.ended).toBe(false);
		await manager.releasePool(dynamicA);
		expect(dynamicA.ended).toBe(true);

		await manager.endAllPools();
		expect(dynamicB.ended).toBe(true);
		expect(tlsVerified.ended).toBe(true);
		expect(ctxA.ended).toBe(true);
	});

	test("differentiates Buffer values and ignores undefined properties or nested key order", async () => {
		const manager = createPoolManager();
		const uri = "postgresql://localhost:5432";

		const caA1 = manager.getPool(uri, {
			ssl: { ca: [Buffer.from("cert-a")], rejectUnauthorized: true },
		});
		const caA2 = manager.getPool(uri, {
			ssl: { rejectUnauthorized: true, ca: [Buffer.from("cert-a")] },
			user: undefined,
		});
		const caB = manager.getPool(uri, {
			ssl: { ca: [Buffer.from("cert-b")], rejectUnauthorized: true },
		});

		expect(caA1).toBe(caA2);
		expect(caA1).not.toBe(caB);

		await manager.endAllPools();
	});
});
