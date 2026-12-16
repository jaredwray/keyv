import { Buffer } from "node:buffer";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createClient } from "@redis/client";

/**
 * A small stand-in for the Upstash Redis REST API, for the tests only. It takes the requests that
 * `@upstash/redis` sends (`/`, `/pipeline` and `/multi-exec`) and runs their commands on a Redis
 * server, so the tests need only the official `redis` image.
 */
export type UpstashProxy = {
	/** The REST URL to give `@upstash/redis`. */
	url: string;
	/** Stops the proxy and closes its Redis connection. */
	close: () => Promise<void>;
};

export type UpstashProxyOptions = {
	/** The Redis server that runs the commands, e.g. `redis://localhost:6379/6`. */
	redisUrl: string;
	/** The token that requests must send as `Authorization: Bearer <token>`. */
	token: string;
	/** The port to listen on. */
	port: number;
};

type Command = Array<string | number | boolean>;
type Reply = { result: unknown } | { error: string };

/**
 * Encodes the strings in a reply as base64, the way Upstash does for a client that sends
 * `Upstash-Encoding: base64`. `@upstash/redis` decodes every string except `OK`.
 * @param value - A reply from Redis.
 * @returns The encoded reply.
 */
function encode(value: unknown): unknown {
	if (typeof value === "string") {
		return value === "OK" ? value : Buffer.from(value).toString("base64");
	}

	if (Array.isArray(value)) {
		return value.map((item) => encode(item));
	}

	return value ?? null;
}

/**
 * Reads a JSON request body.
 * @param request - The incoming request.
 * @returns The parsed body.
 */
async function readBody(request: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) {
		chunks.push(chunk as Buffer);
	}

	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Sends a JSON response.
 * @param response - The server response.
 * @param status - The HTTP status code.
 * @param body - The body to send.
 */
function send(response: ServerResponse, status: number, body: unknown): void {
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
}

/**
 * Starts the proxy.
 * @param options - The Redis server, token and port.
 * @returns The proxy's URL and a function that stops it.
 */
export async function startUpstashProxy(options: UpstashProxyOptions): Promise<UpstashProxy> {
	const redis = createClient({ url: options.redisUrl, RESP: 2 });
	await redis.connect();

	const toArguments = (command: Command): string[] => command.map((argument) => String(argument));

	const runEach = async (commands: Command[]): Promise<Reply[]> => {
		const replies: Reply[] = [];
		for (const command of commands) {
			try {
				replies.push({ result: await redis.sendCommand(toArguments(command)) });
			} catch (error) {
				replies.push({ error: (error as Error).message });
			}
		}

		return replies;
	};

	const runTransaction = async (commands: Command[]): Promise<Reply[]> => {
		const transaction = redis.multi();
		for (const command of commands) {
			transaction.addCommand(toArguments(command));
		}

		const results = await transaction.exec();
		return results.map((result) => ({ result }));
	};

	const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
		if (request.headers.authorization !== `Bearer ${options.token}`) {
			send(response, 401, { error: "Unauthorized" });
			return;
		}

		const base64 = request.headers["upstash-encoding"] === "base64";
		const encodeReply = (reply: Reply): Reply =>
			base64 && "result" in reply ? { result: encode(reply.result) } : reply;
		const path = new URL(request.url ?? "/", "http://localhost").pathname;
		const body = await readBody(request);

		if (path === "/pipeline") {
			send(response, 200, (await runEach(body as Command[])).map(encodeReply));
			return;
		}

		if (path === "/multi-exec") {
			send(response, 200, (await runTransaction(body as Command[])).map(encodeReply));
			return;
		}

		const [reply] = await runEach([body as Command]);
		send(response, "error" in reply ? 400 : 200, encodeReply(reply));
	};

	const server = createServer((request, response) => {
		handle(request, response).catch((error: Error) => {
			send(response, 400, { error: error.message });
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, "127.0.0.1", resolve);
	});

	return {
		url: `http://localhost:${options.port}`,
		close: async () => {
			await new Promise<void>((resolve) => {
				server.close(() => {
					resolve();
				});
			});
			await redis.close();
		},
	};
}
