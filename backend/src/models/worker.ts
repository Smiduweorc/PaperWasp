import { type } from "arktype";

const Lease = type("20 <= string <= 100");

export const TaskParams = type({ taskId: "string.uuid" });
export const ClaimInput = type({
	workerId: "1 <= string <= 100",
	attempt: "1 <= number.integer <= 1000000",
});
export const HeartbeatInput = type({ lease: Lease, progress: "0 <= number.integer <= 100" });
export const OutputInput = type({ lease: Lease, size: "1 <= number.integer <= 1099511627776" });
export const FinishInput = type({
	lease: Lease,
	outcome: "'completed' | 'failed' | 'invalid' | 'infected'",
	"parts?": type({ number: "1 <= number.integer <= 10000", etag: "1 <= string <= 200" })
		.array()
		.or("null"),
	"errorCode?":
		"'converter_failed' | 'timeout' | 'out_of_memory' | 'output_too_large' | 'storage_failed' | 'invalid_input' | 'infected' | 'encrypted_input' | 'scan_failed' | null",
	"detail?": "string <= 20000 | null",
	/** The scanners that looked at the whole input and found nothing. */
	"scan?": "1 <= string <= 200 | null",
	cpuMillis: "0 <= number.integer <= 2147483647",
});
