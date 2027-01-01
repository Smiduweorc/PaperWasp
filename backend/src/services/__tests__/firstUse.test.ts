import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { auditEvents, deliveries, files, jobs, tasks } from "../../db/schema";
import { type Browser, World } from "../../test/world";

/** What people who used PaperWasp for the first time could not find out. */
let world: World;
let owner: Browser;
let adaId: string;
let departmentId: string;

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
	departmentId = (await owner.ok("departments.create", { name: "Design" })).id;
	adaId = await world.person("ada@example.com");
	await owner.ok("departments.setMember", { departmentId, userId: adaId, member: true });
});

async function runningJob() {
	const expiresAt = new Date(Date.now() + 60_000);
	const file = { departmentId, ownerId: adaId, kind: "input" as const, status: "ready" as const };
	const [input] = await world.db
		.insert(files)
		.values({ ...file, name: "film.mov", format: "mov", size: 1, storageKey: "a", expiresAt })
		.returning();
	const [job] = await world.db
		.insert(jobs)
		.values({ departmentId, createdById: adaId, taskCount: 1, keepHours: 1, requestHash: "x" })
		.returning();
	if (!input || !job) throw new Error("Insert returned no row");

	await world.db.insert(tasks).values({
		jobId: job.id,
		departmentId,
		inputFileId: input.id,
		family: "media",
		queue: "convert.media",
		targetFormat: "mp4",
		options: { quality: 80 },
	});

	return job.id;
}

it("tells a person who stopped their conversion, and why", async () => {
	const id = await runningJob();
	const reason = "The workers are needed for the archive";
	await owner.ok("jobs.cancel", { id, reason });

	const ada = await world.signIn("ada@example.com");
	const job = (await ada.get("jobs.byId", { id })).data;
	expect(job).toMatchObject({
		status: "cancelled",
		startedBy: { id: adaId, name: "ada@example.com", isService: false },
		stoppedBy: { name: "owner@example.com" },
		stopReason: reason,
	});
	// The live stream replaces this answer on the screen, so it has to hold the same.
	const cookie = [...ada.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
	const url = `http://localhost/api/v1/jobs/${id}/events`;
	const stream = await (await world.app.handle(new Request(url, { headers: { cookie } }))).text();
	const [, sent = ""] = /^event: job\ndata: (.*)$/m.exec(stream) ?? [];
	expect(JSON.parse(sent)).toEqual(job);
	const [listed] = (await owner.get("jobs.list", { departmentId, everybody: true })).data;
	expect(listed.startedBy.name).toBe("ada@example.com");
	const [own] = (await ada.get("jobs.tasks", { id })).data;
	expect(own.options).toEqual({ quality: 80 });
	const [task] = (await owner.get("operation.tasks", { id })).data;
	expect(task.startedBy.name).toBe("ada@example.com");
	const [event] = await world.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, "job.cancelled"));
	expect(event?.detail).toMatchObject({ reason });
});

it("lets a program test its key and find its department", async () => {
	const account = await owner.ok("serviceAccounts.create", { departmentId, name: "Scanner" });
	const wanted = {
		serviceAccountId: account.id,
		name: "room 12",
		permissions: ["files.convert"],
		allowedRanges: [],
		days: 30,
	};
	const { key } = await owner.ok("serviceAccounts.createKey", wanted);
	const authorization = `Bearer ${key}`;
	const answer = await world.rest("/api/v1/account", { authorization });
	expect(await answer.json()).toMatchObject({
		name: "room 12",
		department: { id: departmentId, name: "Design" },
		permissions: ["files.convert"],
	});
	expect((await world.rest("/api/v1/account", { authorization: "Bearer pw_no" })).status).toBe(
		401,
	);

	const hooks = await world.rest(`/api/v1/webhook-endpoints?departmentId=${departmentId}`, {
		authorization,
	});
	expect(hooks.status).toBe(403);
	expect(await hooks.text()).toContain("An API key cannot do this");
	const more = { ...wanted, permissions: ["department.webhooks"] };
	expect((await owner.call("serviceAccounts.createKey", more)).status).toBe(400);
});

it("invites with a link, and tells approvers that something waits for them", async () => {
	await owner.ok("people.invite", { email: "tom@example.com", name: "Tom" });
	expect(world.mails.at(-1)).toMatchObject({ to: "tom@example.com" });
	expect(world.mails.at(-1)?.text).toMatch(/owner@example\.com.*http/s);

	const samId = await world.person("sam@example.com", "Administrator");
	const change = { userId: samId, email: "other@example.com", reason: "New name" };
	const { approvalId } = await owner.ok("people.edit", change);
	await owner.ok("people.edit", change);
	const asked = world.mails.filter(({ subject }) => subject.includes("approval"));
	expect(asked.map(({ to }) => to)).toEqual(["sam@example.com"]);
	expect(asked[0]?.text).toContain(`/approvals/${approvalId}`);
});

it("says what a webhook last did, and lists a person's departments", async () => {
	const url = "https://hooks.example.com/in";
	const hook = { departmentId, kind: "webhook", name: "Archive", url, events: ["job.completed"] };
	const { id: endpointId } = await owner.ok("webhooks.create", hook);
	const last = async () =>
		(await owner.get("webhooks.list", { departmentId })).data[0].lastResult;
	expect(await last()).toBeNull();

	await owner.ok("webhooks.sendTest", { id: endpointId });
	expect(await last()).toBeNull();
	await world.db.update(deliveries).set({ status: "delivered" });
	expect(await last()).toBe("delivered");
	await world.db.update(deliveries).set({ status: "waiting", lastError: "HTTP 404" });
	expect(await last()).toBe("failed");
	expect((await owner.get("people.byId", { userId: adaId })).data.departments).toEqual([
		{ id: departmentId, name: "Design" },
	]);
});

it("can leave out of the audit trail that somebody read it", async () => {
	await owner.get("audit.list", {});
	const actions = async (input: object) =>
		(await owner.get("audit.list", input)).data.map(
			(event: { action: string }) => event.action,
		);

	expect(await actions({})).toContain("audit.viewed");
	expect(await actions({ withoutLooks: true })).not.toContain("audit.viewed");
	expect(await actions({ withoutLooks: true })).toContain("department.created");
});
