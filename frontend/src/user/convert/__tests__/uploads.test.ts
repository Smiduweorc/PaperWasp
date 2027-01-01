import { describe, expect, it, vi } from "vitest";
import { PartError, type UploadDeps, Uploads } from "../uploads";

const PART = 10;

function ticket(size: number, id = "f1") {
	const count = Math.ceil(size / PART);

	return {
		id,
		partBytes: PART,
		parts: Array.from({ length: count }, (_, i) => ({
			number: i + 1,
			size: Math.min(PART, size - i * PART),
			url: `old/${id}/${i + 1}`,
		})),
	};
}

const fileOf = (size: number, name = "a.png") => new File(["x".repeat(size)], name);

function setUp(over: Partial<UploadDeps> = {}) {
	const deps: UploadDeps = {
		create: vi.fn(async ({ size, name }) => ticket(size, name)),
		resume: vi.fn(async () => {
			throw new Error("not expected");
		}),
		complete: vi.fn(async () => undefined),
		putPart: vi.fn(async (url) => `etag of ${url}`),
		saved: { find: () => undefined, keep: vi.fn(), forget: vi.fn() },
		wait: async () => undefined,
		describe: (error) => (error as Error).message,
		...over,
	};

	return { deps, uploads: new Uploads(deps) };
}

describe("Uploads", () => {
	it("sends every part once and completes in order", async () => {
		const { deps, uploads } = setUp();
		uploads.add([fileOf(25)]);
		await uploads.settled();

		expect(uploads.items()[0]).toMatchObject({
			state: "ready",
			sentBytes: 25,
			fileId: "a.png",
		});
		expect(vi.mocked(deps.putPart).mock.calls.map(([, bytes]) => bytes.size)).toEqual([
			10, 10, 5,
		]);
		expect(deps.complete).toHaveBeenCalledWith("a.png", [
			{ number: 1, etag: "etag of old/a.png/1" },
			{ number: 2, etag: "etag of old/a.png/2" },
			{ number: 3, etag: "etag of old/a.png/3" },
		]);
	});

	it("never has more than four parts on their way, over all files", async () => {
		let running = 0;
		let most = 0;
		const { uploads } = setUp({
			putPart: async () => {
				running += 1;
				most = Math.max(most, running);
				await new Promise((resolve) => setTimeout(resolve, 1));
				running -= 1;

				return "etag";
			},
		});
		uploads.add([fileOf(60, "a"), fileOf(60, "b"), fileOf(60, "c")]);
		await uploads.settled();

		expect(most).toBe(4);
		expect(uploads.items().map(({ state }) => state)).toEqual(["ready", "ready", "ready"]);
	});

	it("tries a part again after a lost connection", async () => {
		const putPart = vi
			.fn<UploadDeps["putPart"]>()
			.mockRejectedValueOnce(new PartError("connection lost"))
			.mockResolvedValue("etag");
		const { uploads } = setUp({ putPart });
		uploads.add([fileOf(5)]);
		await uploads.settled();

		expect(putPart).toHaveBeenCalledTimes(2);
		expect(uploads.items()[0]?.state).toBe("ready");
	});

	it("gives up after six tries, and can be started again", async () => {
		const putPart = vi
			.fn<UploadDeps["putPart"]>()
			.mockRejectedValue(new PartError("connection lost"));
		const { uploads } = setUp({ putPart });
		uploads.add([fileOf(5)]);
		await uploads.settled();

		expect(putPart).toHaveBeenCalledTimes(6);
		expect(uploads.items()[0]).toMatchObject({ state: "failed", error: "connection lost" });

		putPart.mockResolvedValue("etag");
		uploads.retry("file-1");
		await uploads.settled();
		expect(uploads.items()[0]).toMatchObject({ state: "ready", error: undefined });
	});

	it("asks once for new addresses when several parts find theirs expired", async () => {
		const resume = vi.fn(async () => ({
			...ticket(30),
			parts: ticket(30).parts.map((part) => ({
				...part,
				url: part.url.replace("old", "new"),
			})),
		}));
		const { uploads } = setUp({
			resume,
			putPart: async (url) => {
				if (url.startsWith("old")) throw new PartError("expired", { expired: true });

				return "etag";
			},
		});
		uploads.add([fileOf(30)]);
		await uploads.settled();

		expect(resume).toHaveBeenCalledTimes(1);
		expect(uploads.items()[0]?.state).toBe("ready");
	});

	it("goes on with an upload that an earlier page left behind", async () => {
		const { deps, uploads } = setUp({
			saved: { find: () => "f1", keep: vi.fn(), forget: vi.fn() },
			resume: vi.fn(async () => ({
				...ticket(25),
				parts: ticket(25).parts.slice(2),
				done: [
					{ number: 2, etag: "two" },
					{ number: 1, etag: "one" },
				],
			})),
		});
		uploads.add([fileOf(25)]);
		await uploads.settled();

		expect(deps.create).not.toHaveBeenCalled();
		expect(deps.putPart).toHaveBeenCalledTimes(1);
		expect(deps.complete).toHaveBeenCalledWith("f1", [
			{ number: 1, etag: "one" },
			{ number: 2, etag: "two" },
			{ number: 3, etag: "etag of old/f1/3" },
		]);
	});

	it("stops the request of a removed file and reports nothing", async () => {
		const aborted = vi.fn();
		const { deps, uploads } = setUp({
			putPart: (_url, _bytes, _progress, signal) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener("abort", () => {
						aborted();
						reject(signal.reason);
					});
				}),
		});
		uploads.add([fileOf(5)]);
		await vi.waitFor(() => expect(uploads.items()[0]?.fileId).toBe("a.png"));
		await vi.waitFor(() => expect(uploads.items()[0]?.state).toBe("uploading"));

		expect(uploads.remove("file-1")).toBe("a.png");
		await vi.waitFor(() => expect(aborted).toHaveBeenCalled());
		expect(uploads.items()).toEqual([]);
		expect(deps.complete).not.toHaveBeenCalled();
	});

	it("does not try again what the server refused", async () => {
		const { deps, uploads } = setUp({
			create: vi.fn(async () => {
				throw new Error("Files can have at most 10 bytes.");
			}),
		});
		uploads.add([fileOf(5)]);
		await uploads.settled();

		expect(deps.create).toHaveBeenCalledTimes(1);
		expect(uploads.items()[0]?.error).toBe("Files can have at most 10 bytes.");
	});
});
