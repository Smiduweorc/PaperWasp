-- Owner can only be given with `bun run create-owner`. Administrator ranks right below it.
INSERT INTO "roles" ("name", "position", "is_everyone", "permissions") VALUES
	('Everyone', -1, true, ARRAY['files.convert']),
	('Administrator', 999999, false, ARRAY['administrator']),
	('Owner', 1000000, false, ARRAY['administrator']);
--> statement-breakpoint
CREATE FUNCTION refuse_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'audit events cannot be changed or deleted';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_insert_only
	BEFORE UPDATE OR DELETE OR TRUNCATE ON "audit_events"
	FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_change();
