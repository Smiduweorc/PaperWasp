import * as models from "../../models/settings";
import * as settings from "../../services/settings.service";
import { protectedProcedure, router } from "../trpc";

// trpc.settings.*: the organisation's, or one department's when departmentId is given.
export const settingsRouter = router({
	get: protectedProcedure
		.input(models.SettingsScopeInput)
		.query(({ ctx, input }) => settings.getSettings(ctx, input)),
	preview: protectedProcedure
		.input(models.SettingsPatch)
		.query(({ ctx, input }) => settings.previewSettings(ctx, input)),
	change: protectedProcedure
		.input(models.ChangeSettingsInput)
		.mutation(({ ctx, input }) => settings.changeSettings(ctx, input)),
	versions: protectedProcedure
		.input(models.ListSettingVersionsInput)
		.query(({ ctx, input }) => settings.listSettingVersions(ctx, input)),
	restore: protectedProcedure
		.input(models.RestoreSettingsInput)
		.mutation(({ ctx, input }) => settings.restoreSettings(ctx, input)),
});
