ALTER TABLE "audit_seals" ADD COLUMN "events_deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "deliveries_queued_idx" ON "deliveries" USING btree ("next_attempt_at") WHERE "deliveries"."status" = 'queued';
--> statement-breakpoint
-- The one way an audit event leaves the database: with its whole seal, after at least 30
-- days, and only when the seal is recorded. The archive keeps it.
CREATE FUNCTION expire_audit_seal(keep_days integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE seal public.audit_seals;
BEGIN
	SELECT * INTO seal FROM public.audit_seals
	WHERE events_deleted_at IS NULL
		AND created_at < now() - make_interval(days => greatest(keep_days, 30))
	ORDER BY number LIMIT 1 FOR UPDATE SKIP LOCKED;

	IF NOT FOUND THEN RETURN false; END IF;

	PERFORM set_config('paperwasp.audit_expiry', 'on', true);
	DELETE FROM public.audit_events WHERE xid >= seal.from_xid AND xid < seal.to_xid;
	PERFORM set_config('paperwasp.audit_expiry', 'off', true);
	UPDATE public.audit_seals SET events_deleted_at = now() WHERE number = seal.number;
	RETURN true;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION expire_audit_seal(integer) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION refuse_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	-- Only expire_audit_seal runs with the owner's rights. The processes have none to delete.
	IF TG_OP = 'DELETE' AND current_setting('paperwasp.audit_expiry', true) = 'on' THEN
		RETURN NULL;
	END IF;

	RAISE EXCEPTION 'audit events cannot be changed or deleted';
END
$$;
