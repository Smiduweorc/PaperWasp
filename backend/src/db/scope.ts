import type { Pool, PoolClient, QueryResult } from "pg";

/** The departments whose rows a caller may touch. "*" is for administrators. */
export type Scope = "*" | readonly string[];

/** What each connection was last told, so that most queries need no extra round trip. */
const told = new WeakMap<PoolClient, string>();

/**
 * A view of the pool in which every connection first learns who is asking. PostgreSQL
 * then hides the rows of all other departments (deploy/sql/roles.sql), also from a query
 * that forgot to filter. Drizzle knows a pool by "Pool" in its class name.
 */
export class ScopedPool {
	readonly #scope: string;

	constructor(
		private readonly pool: Pool,
		scope: Scope,
	) {
		this.#scope = scope === "*" ? "*" : scope.join(",");
	}

	async connect(): Promise<PoolClient> {
		const client = await this.pool.connect();

		// Compared on every checkout: a connection that served somebody else is told anew.
		if (told.get(client) === this.#scope) return client;

		try {
			await client.query("select set_config('paperwasp.departments', $1, false)", [
				this.#scope,
			]);
			told.set(client, this.#scope);

			return client;
		} catch (error) {
			client.release(true);

			throw error;
		}
	}

	async query(...args: Parameters<PoolClient["query"]>): Promise<QueryResult> {
		const client = await this.connect();

		try {
			return (await client.query(...args)) as unknown as QueryResult;
		} finally {
			client.release();
		}
	}
}
