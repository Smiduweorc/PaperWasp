import { describe, expect, it, vi } from "vitest";
import { count, exposition, gauge, observe } from "../metrics";

const log = { warn: vi.fn() };

describe("exposition", () => {
	it("adds up counters and escapes labels", async () => {
		count("paperwasp_deliveries_total", { outcome: 'a"b' });
		count("paperwasp_deliveries_total", { outcome: 'a"b' }, 2);

		expect(await exposition(log)).toContain(
			'# TYPE paperwasp_deliveries_total counter\npaperwasp_deliveries_total{outcome="a\\"b"} 3\n',
		);
	});

	it("puts a value on the edge of a bucket inside it, and a slow one only in +Inf", async () => {
		observe("paperwasp_http_request_seconds", { route: "/x" }, 0.01);
		observe("paperwasp_http_request_seconds", { route: "/x" }, 31);
		const text = await exposition(log);

		expect(text).toContain('_bucket{route="/x",le="0.01"} 1\n');
		expect(text).toContain('_bucket{route="/x",le="30"} 1\n');
		expect(text).toContain('_bucket{route="/x",le="+Inf"} 2\n');
		expect(text).toContain('_count{route="/x"} 2\n');
	});

	it("leaves out a gauge that cannot be read, and keeps the others", async () => {
		gauge("paperwasp_tasks", () => Promise.reject(new Error("down")));
		gauge("paperwasp_audit_unsealed_seconds", () => [[{}, 5]]);
		const text = await exposition(log);

		expect(text).not.toContain("paperwasp_tasks{");
		expect(text).toContain("paperwasp_audit_unsealed_seconds 5\n");
		expect(log.warn).toHaveBeenCalledOnce();
	});
});
