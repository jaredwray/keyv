/**
 * Calls a function for each item, with no more than `limit` calls at the same time. The results
 * have the same order as the items. When one call fails, the workers start no more calls, and the
 * promise rejects with that error.
 * @param items - The items.
 * @param limit - The maximum number of calls at the same time.
 * @param fn - The function to call for each item.
 * @returns The results in item order.
 */
export async function mapWithConcurrency<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	let failed = false;
	const worker = async () => {
		while (!failed && next < items.length) {
			const index = next++;
			try {
				results[index] = await fn(items[index] as T, index);
			} catch (error) {
				failed = true;
				throw error;
			}
		}
	};

	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

/**
 * Splits items into chunks.
 * @param items - The items.
 * @param size - The maximum size of a chunk.
 * @returns The chunks.
 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		chunks.push(items.slice(index, index + size));
	}

	return chunks;
}
