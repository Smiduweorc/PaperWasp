import type { Type } from "arktype";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

export interface ApiResponse {
	description: string;
	/** JSON body as the client receives it. Omit for error statuses; they use ErrorBody. */
	schema?: Type;
	/** The response replaces the session cookies (Set-Cookie). */
	setsCookies?: boolean;
}

/** What Elysia cannot know about a route. Its path, method and input come from the route. */
export interface Operation {
	summary: string;
	description?: string;
	tags: readonly string[];
	/** The tRPC procedure that does the same, as `router.procedure`. */
	procedure?: string;
	/** By status code. A string describes an error status. */
	responses: Record<number, ApiResponse | string>;
}

export interface ApiRoute extends Operation {
	method: HttpMethod;
	/** The full path, as in Elysia: `/api/v1/jobs/:id`. */
	path: string;
	operationId: string;
	/** Without a session or an API key the answer is 401. */
	signedIn: boolean;
	params?: Type;
	query?: Type;
	body?: Type;
}

const operations = new Map<string, Operation>();
const components = new Map<string, Type>();

/**
 * Describes operations by id, which generated clients use as the method name. Returns what each
 * route takes as `detail`.
 */
export function describeOperations<Id extends string>(
	list: Record<Id, Operation>,
): Record<Id, { operationId: string }> {
	const details = Object.entries<Operation>(list).map(([operationId, operation]) => {
		operations.set(operationId, operation);

		return [operationId, { operationId }];
	});

	return Object.fromEntries(details);
}

export const operationOf = (operationId: string): Operation | undefined =>
	operations.get(operationId);

/**
 * Lists a schema under components with this id, and refers to it by $ref. Two different schemas
 * under one id is an error.
 */
export const named = <T extends Type>(id: string, schema: T): T => {
	const existing = components.get(id);

	if (existing && existing !== schema) throw new Error(`Two schemas are named ${id}.`);

	components.set(id, schema);

	return schema;
};

export const namedComponents = (): ReadonlyMap<string, Type> => components;
