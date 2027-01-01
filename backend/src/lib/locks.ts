/** Every fixed advisory lock, in one place, because two with the same number block each other. */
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
