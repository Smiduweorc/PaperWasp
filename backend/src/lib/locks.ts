/** All fixed advisory locks. Two with the same number would block each other. */
export const LOCKS = {
	/** Everything that changes who may do what. */
	access: 7_001,
	/** Releasing tasks to RabbitMQ. */
	release: 7_002,
	/** Sealing the audit trail. */
	seal: 7_003,
	/** Counting usage. */
	usage: 7_004,
	/** Bringing the database up to date. */
	migrate: 7_005,
} as const;
