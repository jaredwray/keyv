import { describe, expect, test, vi } from "vitest";
import KeyvValkey from "../src/index.js";

describe("clear with non-blocking SCAN and chunked UNLINK", () => {
	test("uses cursor-based SCAN instead of KEYS and chunks UNLINK batches in standalone mode", async () => {
		const page1 = Array.from({ length: 1200 }, (_, i) => `namespace:tenant-a::k${i}`);
		const page2 = ["namespace:tenant-a::last"];
		const keysSpy = vi.fn(async () => [...page1, ...page2]);
		const scanSpy = vi
			.fn()
			.mockResolvedValueOnce(["42", page1])
			.mockResolvedValueOnce(["84", []])
			.mockResolvedValueOnce(["0", page2]);
		const unlinkBatches: string[][] = [];
		const unlinkSpy = vi.fn(async (batch: string[]) => {
			unlinkBatches.push(batch);
			return batch.length;
		});

		const mockClient = {
			options: { family: 4 },
			on: vi.fn(),
			removeListener: vi.fn(),
			keys: keysSpy,
			scan: scanSpy,
			unlink: unlinkSpy,
		};

		// biome-ignore lint/suspicious/noExplicitAny: unit test mock for iovalkey client
		const store = new KeyvValkey(mockClient as any, { namespace: "tenant-a", useSets: false });
		await store.clear();

		expect(keysSpy).not.toHaveBeenCalled();
		expect(scanSpy).toHaveBeenCalledTimes(3);
		expect(scanSpy).toHaveBeenNthCalledWith(
			1,
			"0",
			"MATCH",
			"namespace:tenant-a::*",
			"COUNT",
			1000,
		);
		expect(scanSpy).toHaveBeenNthCalledWith(
			2,
			"42",
			"MATCH",
			"namespace:tenant-a::*",
			"COUNT",
			1000,
		);
		expect(scanSpy).toHaveBeenNthCalledWith(
			3,
			"84",
			"MATCH",
			"namespace:tenant-a::*",
			"COUNT",
			1000,
		);
		expect(unlinkBatches.map((batch) => batch.length)).toEqual([1000, 200, 1]);
		expect(unlinkBatches.flat()).toEqual([...page1, ...page2]);
	});

	test("scans every master node without KEYS in cluster mode", async () => {
		const node1KeysSpy = vi.fn(async () => ["namespace:ns::a"]);
		const node2KeysSpy = vi.fn(async () => ["namespace:ns::b"]);
		const node1ScanSpy = vi.fn().mockResolvedValueOnce(["0", ["namespace:ns::a"]]);
		const node2ScanSpy = vi.fn().mockResolvedValueOnce(["0", ["namespace:ns::b"]]);
		const unlinkSpy = vi.fn(async (batch: string[]) => batch.length);

		const mockCluster = {
			options: {},
			isCluster: true,
			on: vi.fn(),
			removeListener: vi.fn(),
			nodes: vi.fn(() => [
				{ keys: node1KeysSpy, scan: node1ScanSpy },
				{ keys: node2KeysSpy, scan: node2ScanSpy },
			]),
			unlink: unlinkSpy,
		};

		// biome-ignore lint/suspicious/noExplicitAny: unit test mock for iovalkey cluster
		const store = new KeyvValkey(mockCluster as any, { namespace: "ns", useSets: false });
		await store.clear();

		expect(node1KeysSpy).not.toHaveBeenCalled();
		expect(node2KeysSpy).not.toHaveBeenCalled();
		expect(node1ScanSpy).toHaveBeenCalledWith("0", "MATCH", "namespace:ns::*", "COUNT", 1000);
		expect(node2ScanSpy).toHaveBeenCalledWith("0", "MATCH", "namespace:ns::*", "COUNT", 1000);
		const unlinked = unlinkSpy.mock.calls.flatMap((call) => call[0]).sort();
		expect(unlinked).toEqual(["namespace:ns::a", "namespace:ns::b"]);
	});
});
