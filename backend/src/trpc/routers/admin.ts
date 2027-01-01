import { ExportAuditInput, ListAuditInput, VerifyAuditInput } from "../../models/audit";
import * as models from "../../models/people";
import { auditState, exportAudit, listAudit, verifyAudit } from "../../services/audit.service";
import * as departments from "../../services/department.service";
import * as people from "../../services/people.service";
import * as roles from "../../services/role.service";
import { protectedProcedure, router } from "../trpc";

/** The services decide who may do what; a procedure here only needs somebody signed in. */

// trpc.people.*
export const peopleRouter = router({
	list: protectedProcedure
		.input(models.ListPeopleInput)
		.query(({ ctx, input }) => people.listPeople(ctx, input)),
	byId: protectedProcedure
		.input(models.PersonInput)
		.query(({ ctx, input }) => people.getPerson(ctx, input)),
	names: protectedProcedure
		.input(models.NamesInput)
		.query(({ ctx, input }) => people.namesOf(ctx, input)),
	invite: protectedProcedure
		.input(models.InviteInput)
		.mutation(({ ctx, input }) => people.invite(ctx, input)),
	edit: protectedProcedure
		.input(models.EditPersonInput)
		.mutation(({ ctx, input }) => people.editPerson(ctx, input)),
	setRoles: protectedProcedure
		.input(models.SetRolesInput)
		.mutation(({ ctx, input }) => people.setPersonRoles(ctx, input)),
	disable: protectedProcedure
		.input(models.PersonReasonInput)
		.mutation(({ ctx, input }) => people.disablePerson(ctx, input)),
	enable: protectedProcedure
		.input(models.PersonReasonInput)
		.mutation(({ ctx, input }) => people.enablePerson(ctx, input)),
	endSessions: protectedProcedure
		.input(models.PersonReasonInput)
		.mutation(({ ctx, input }) => people.endPersonSessions(ctx, input)),
	resetAuthenticator: protectedProcedure
		.input(models.PersonReasonInput)
		.mutation(({ ctx, input }) => people.resetPersonAuthenticator(ctx, input)),
});

// trpc.roles.*
export const rolesRouter = router({
	members: protectedProcedure
		.input(models.RoleMembersInput)
		.query(({ ctx, input }) => people.listRoleMembers(ctx, input)),
	changeMembers: protectedProcedure
		.input(models.ChangeMembersInput)
		.mutation(({ ctx, input }) => people.changeRoleMembers(ctx, input)),
	list: protectedProcedure.query(({ ctx }) => roles.listRoles(ctx)),
	create: protectedProcedure
		.input(models.CreateRoleInput)
		.mutation(({ ctx, input }) => roles.createRole(ctx, input)),
	update: protectedProcedure
		.input(models.UpdateRoleInput)
		.mutation(({ ctx, input }) => roles.updateRole(ctx, input)),
	reorder: protectedProcedure
		.input(models.ReorderRolesInput)
		.mutation(({ ctx, input }) => roles.reorderRoles(ctx, input)),
	delete: protectedProcedure
		.input(models.RoleInput)
		.mutation(({ ctx, input }) => roles.deleteRole(ctx, input)),
});

// trpc.departments.*
export const departmentsRouter = router({
	list: protectedProcedure.query(({ ctx }) => departments.listDepartments(ctx)),
	members: protectedProcedure
		.input(models.DepartmentInput)
		.query(({ ctx, input }) => departments.listMembers(ctx, input)),
	overrides: protectedProcedure
		.input(models.DepartmentInput)
		.query(({ ctx, input }) => departments.listOverrides(ctx, input)),
	findPeople: protectedProcedure
		.input(models.FindPeopleInput)
		.query(({ ctx, input }) => departments.findPeople(ctx, input)),
	setMember: protectedProcedure
		.input(models.MemberInput)
		.mutation(({ ctx, input }) => departments.setMember(ctx, input)),
	setOverride: protectedProcedure
		.input(models.OverrideInput)
		.mutation(({ ctx, input }) => departments.setOverride(ctx, input)),
});

// trpc.departments.* in the admin panel only
export const newDepartmentRouter = router({
	create: protectedProcedure
		.input(models.CreateDepartmentInput)
		.mutation(({ ctx, input }) => departments.createDepartment(ctx, input)),
});

// trpc.audit.*
export const auditRouter = router({
	state: protectedProcedure.query(({ ctx }) => auditState(ctx)),
	list: protectedProcedure.input(ListAuditInput).query(({ ctx, input }) => listAudit(ctx, input)),
	/** Streams JSON Lines in pieces, which needs a client that reads tRPC's stream format. */
	export: protectedProcedure
		.input(ExportAuditInput)
		.query(({ ctx, input }) => exportAudit(ctx, input)),
	verify: protectedProcedure
		.input(VerifyAuditInput)
		.mutation(({ ctx, input }) => verifyAudit(ctx, input)),
});
