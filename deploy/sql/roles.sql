-- One database role per process, with the least each needs. Run as the database owner
-- after every migration: bun run db:roles. Safe to run again.
--
-- No process may change or delete audit events: a trigger refuses it as well.

DO $$
DECLARE name text;
BEGIN
	FOREACH name IN ARRAY ARRAY['api', 'admin', 'gateway', 'dispatcher', 'notifier', 'sealer'] LOOP
		IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'paperwasp_' || name) THEN
			EXECUTE format('CREATE ROLE %I', 'paperwasp_' || name);
		END IF;
		-- Start from nothing, so that a right removed from this file is gone afterwards.
		EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', 'paperwasp_' || name);
		EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', 'paperwasp_' || name);
	END LOOP;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- A temporary table comes before the real one of the same name, unless pg_temp is named
-- last. So an empty "user_roles" could make the functions below think nobody is protected.
DO $$ BEGIN
	EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END $$;
ALTER FUNCTION expire_audit_seal(integer) SET search_path = pg_catalog, public, pg_temp;

-- API: people and systems. Cannot create people, edit roles, give roles, approve
-- requests, pause converters or read the audit trail.
GRANT SELECT ON users, roles, user_roles, departments, department_members,
	department_overrides, sessions, refresh_tokens, revoked_tokens, code_challenges,
	authenticators, recovery_codes, service_accounts, api_keys, files, jobs, tasks,
	setting_versions, webhook_endpoints, events, deliveries, approvals, audit_seals,
	usage_hours, storage_days TO paperwasp_api;
GRANT UPDATE (name, email, updated_at) ON users TO paperwasp_api;
-- Changes nothing: a row lock needs the right to change one column (createEndpoint).
GRANT UPDATE (created_at) ON departments TO paperwasp_api;
GRANT INSERT ON authenticators TO paperwasp_api;
-- Never whose it is.
GRANT UPDATE (encrypted_secret, last_step, confirmed_at) ON authenticators TO paperwasp_api;
GRANT INSERT, UPDATE ON service_accounts, api_keys, files, jobs, tasks
	TO paperwasp_api;
GRANT INSERT ON sessions, refresh_tokens, code_challenges, recovery_codes TO paperwasp_api;
-- Never which app, which person or how long.
GRANT UPDATE (ended_at, last_used_at, access_token_id, access_expires_at, email_code_at,
	authenticator_at) ON sessions TO paperwasp_api;
GRANT UPDATE (used_at) ON refresh_tokens TO paperwasp_api;
GRANT UPDATE (wrong_tries) ON code_challenges TO paperwasp_api;
GRANT DELETE ON refresh_tokens, code_challenges, authenticators, recovery_codes
	TO paperwasp_api;
-- Approvals: may ask for one, never decide one.
GRANT INSERT ON revoked_tokens, setting_versions, events, audit_events, approvals
	TO paperwasp_api;
GRANT INSERT, UPDATE, DELETE ON department_members, department_overrides, webhook_endpoints,
	deliveries TO paperwasp_api;

-- A flaw in the user app must not open the admin panel. So the API can start sessions and
-- codes for the user app only, and cannot change how somebody with a protected permission
-- signs in. They do that in the panel. The list is PROTECTED_PERMISSIONS in
-- backend/src/auth/permissions.ts; a test compares the two.
CREATE OR REPLACE FUNCTION has_protected_permission(person uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
	SELECT EXISTS (
		SELECT FROM public.user_roles JOIN public.roles ON roles.id = user_roles.role_id
		WHERE user_roles.user_id = person AND roles.permissions && ARRAY[
			'files.open_others', 'people.edit', 'settings.manage', 'roles.manage',
			'audit.view_all', 'audit.export', 'approvals.decide', 'administrator'])
$$;

CREATE OR REPLACE FUNCTION keep_apps_apart() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE is_refused boolean;
BEGIN
	IF current_user <> 'paperwasp_api' THEN
		RETURN COALESCE(NEW, OLD);
	END IF;

	-- Ending a session is always allowed. Reviving one of the panel's, or marking it as
	-- confirmed with a code, is not.
	IF TG_TABLE_NAME = 'sessions' AND TG_OP = 'UPDATE' THEN
		is_refused := to_jsonb(OLD) ->> 'surface' <> 'user' AND (
			to_jsonb(NEW) ->> 'ended_at' IS NULL
			OR to_jsonb(NEW) - 'ended_at' <> to_jsonb(OLD) - 'ended_at');
	ELSE is_refused := CASE TG_TABLE_NAME
		WHEN 'sessions' THEN to_jsonb(NEW) ->> 'surface' <> 'user'
		WHEN 'code_challenges' THEN to_jsonb(NEW) ->> 'surface' <> 'user'
		WHEN 'refresh_tokens' THEN NOT EXISTS (SELECT FROM public.sessions
			WHERE id = (to_jsonb(NEW) ->> 'session_id')::uuid AND surface = 'user')
		WHEN 'setting_versions' THEN to_jsonb(NEW) ->> 'department_id' IS NULL
		WHEN 'approvals' THEN to_jsonb(NEW) ->> 'status' <> 'pending'
		WHEN 'users' THEN has_protected_permission((to_jsonb(OLD) ->> 'id')::uuid)
		ELSE has_protected_permission((to_jsonb(NEW) ->> 'user_id')::uuid)
			OR has_protected_permission((to_jsonb(OLD) ->> 'user_id')::uuid)
	END;
	END IF;

	IF is_refused THEN
		RAISE EXCEPTION 'permission denied: only the admin panel may do this'
			USING ERRCODE = 'insufficient_privilege';
	END IF;

	RETURN COALESCE(NEW, OLD);
END
$$;

CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT OR UPDATE ON sessions
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT ON refresh_tokens
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT ON code_challenges
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();
-- The organisation's settings and every decision belong to the panel.
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT ON setting_versions
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT ON approvals
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE UPDATE OF email ON users
	FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION keep_apps_apart();
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT OR UPDATE OR DELETE ON authenticators
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();
CREATE OR REPLACE TRIGGER keep_apps_apart BEFORE INSERT OR UPDATE OR DELETE ON recovery_codes
	FOR EACH ROW EXECUTE FUNCTION keep_apps_apart();

-- Nor may the API read them: it has the key, so it could work out an administrator's codes.
-- That is why administrators use the user app with a code by email.
DO $$
DECLARE rule record;
BEGIN
	FOR rule IN SELECT * FROM (VALUES
		('code_challenges', 'surface = ''user'''),
		('authenticators', 'NOT has_protected_permission(user_id)'),
		('recovery_codes', 'NOT has_protected_permission(user_id)')) AS t (name, condition) LOOP
		EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', rule.name);
		EXECUTE format('DROP POLICY IF EXISTS user_app ON %I', rule.name);
		EXECUTE format('DROP POLICY IF EXISTS other_processes ON %I', rule.name);
		EXECUTE format('CREATE POLICY user_app ON %I TO paperwasp_api USING (%s)',
			rule.name, rule.condition);
		EXECUTE format('CREATE POLICY other_processes ON %I
			TO paperwasp_admin, paperwasp_dispatcher USING (true)', rule.name);
	END LOOP;
END
$$;

-- Admin API: people, roles, limits, operation, audit. Its own address and its own keys.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO paperwasp_admin;
GRANT INSERT, UPDATE ON users, roles, departments, sessions, refresh_tokens, code_challenges,
	authenticators, recovery_codes, approvals, converter_pauses, deliveries,
	webhook_endpoints TO paperwasp_admin;
GRANT DELETE ON roles, refresh_tokens, code_challenges, authenticators, recovery_codes,
	converter_pauses TO paperwasp_admin;
GRANT INSERT, DELETE ON user_roles, department_members, department_overrides TO paperwasp_admin;
GRANT UPDATE ON department_overrides, files, jobs, tasks, api_keys TO paperwasp_admin;
GRANT INSERT ON revoked_tokens, setting_versions, events, audit_events TO paperwasp_admin;

-- Worker gateway: tasks and their files. Knows nothing about people or sessions.
GRANT SELECT, UPDATE ON jobs, tasks TO paperwasp_gateway;
GRANT SELECT, INSERT, UPDATE ON files, task_attempts TO paperwasp_gateway;
GRANT SELECT ON setting_versions TO paperwasp_gateway;
GRANT SELECT, INSERT ON events, deliveries TO paperwasp_gateway;
GRANT INSERT ON audit_events TO paperwasp_gateway;
-- Never the URL or the secret. The update right is for the row lock in recordEvent.
GRANT SELECT (id, department_id, events, disabled_at), UPDATE (failing_since)
	ON webhook_endpoints TO paperwasp_gateway;

-- Dispatcher: releases, repairs, deletes what is over.
GRANT SELECT, UPDATE, DELETE ON jobs, tasks, files, events, deliveries TO paperwasp_dispatcher;
GRANT INSERT ON events, deliveries TO paperwasp_dispatcher;
GRANT SELECT, UPDATE ON task_attempts TO paperwasp_dispatcher;
GRANT SELECT ON departments, converter_pauses, setting_versions TO paperwasp_dispatcher;
GRANT SELECT, UPDATE ON approvals TO paperwasp_dispatcher;
GRANT INSERT ON audit_events TO paperwasp_dispatcher;
GRANT SELECT, INSERT, UPDATE, DELETE ON usage_hours, storage_days TO paperwasp_dispatcher;
GRANT SELECT, DELETE, UPDATE (created_at) ON sessions, code_challenges TO paperwasp_dispatcher;
GRANT SELECT, DELETE, UPDATE (expires_at) ON revoked_tokens TO paperwasp_dispatcher;
GRANT SELECT (id, department_id, events, disabled_at), UPDATE (failing_since)
	ON webhook_endpoints TO paperwasp_dispatcher;

-- Notifier: one delivery at a time.
GRANT SELECT, UPDATE ON deliveries, webhook_endpoints TO paperwasp_notifier;
GRANT SELECT ON events, departments TO paperwasp_notifier;
-- For webhook.disabled, when an endpoint has failed for days.
GRANT INSERT ON audit_events TO paperwasp_notifier;

-- Audit sealer: reads events, adds seals.
GRANT SELECT ON audit_events, setting_versions TO paperwasp_sealer;
GRANT EXECUTE ON FUNCTION expire_audit_seal(integer) TO paperwasp_sealer;
GRANT SELECT, INSERT ON audit_seals TO paperwasp_sealer;

-- Row-level security. The API tells each connection which departments its caller may see
-- (backend/src/db/scope.ts), and nothing else is visible, also to a query that forgot its
-- filter. "*" is for administrators. Unset means none. The owner role is not limited, so
-- no process may run as the owner in production.
DO $$
DECLARE name text;
BEGIN
	FOREACH name IN ARRAY ARRAY['files', 'jobs', 'tasks', 'task_attempts', 'events', 'deliveries',
		'webhook_endpoints', 'usage_hours', 'storage_days'] LOOP
		EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
		EXECUTE format('DROP POLICY IF EXISTS own_departments ON %I', name);
		EXECUTE format('DROP POLICY IF EXISTS every_department ON %I', name);
		EXECUTE format($policy$
			CREATE POLICY own_departments ON %I TO paperwasp_api USING (
				(SELECT current_setting('paperwasp.departments', true)) = '*'
				-- As text: PostgreSQL may work out both sides, and '*' is not a uuid.
				OR department_id::text = ANY (string_to_array(
					(SELECT current_setting('paperwasp.departments', true)), ','))
			)$policy$, name);
		-- These work for all departments. What they may do is limited by the grants above.
		EXECUTE format('CREATE POLICY every_department ON %I
			TO paperwasp_admin, paperwasp_gateway, paperwasp_dispatcher, paperwasp_notifier
			USING (true)', name);
	END LOOP;
END
$$;
