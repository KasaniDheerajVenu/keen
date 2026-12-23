-- Define the checked platform and bootstrap functions before installing their policies.
SET LOCAL search_path = keen, pg_catalog;
GRANT CREATE ON SCHEMA keen TO keen_lookup;

CREATE FUNCTION keen.is_platform_actor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT coalesce(current_setting('keen.platform', true) = 'true', false)
    AND EXISTS (
      SELECT 1 FROM admin_users
      WHERE id = nullif(current_setting('keen.admin_id', true), '')::uuid
        AND is_platform_admin AND status = 'ACTIVE'
    )
$$;

CREATE FUNCTION keen.is_tenant_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM admin_memberships m JOIN tenants t ON t.id=m.tenant_id
    JOIN admin_users u ON u.id=m.admin_user_id
    WHERE m.tenant_id=keen.tenant_context() AND m.role='TENANT_ADMIN' AND m.status='ACTIVE'
      AND u.id=nullif(current_setting('keen.admin_id',true),'')::uuid AND u.status='ACTIVE' AND t.status='ACTIVE'
  )
$$;

CREATE OR REPLACE FUNCTION keen.platform_metrics(start_date date,end_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
DECLARE metrics jsonb;
BEGIN
  IF NOT keen.is_platform_actor() THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_build_object('tenants',(SELECT count(*) FROM tenants),
    'activeTenants',(SELECT count(*) FROM tenants WHERE status='ACTIVE'),
    'evaluations',count(id),'resolved',count(id) FILTER(WHERE decision='RESOLVE'),
    'retries',count(id) FILTER(WHERE decision='RETRY'),'escalated',count(id) FILTER(WHERE decision='ESCALATE'))
  INTO metrics FROM evaluations
  WHERE processing_status='COMPLETED' AND created_at>=start_date AND created_at<end_date+1;
  RETURN metrics;
END
$$;

CREATE FUNCTION keen.auth_attempt_counts(requested_action text, ip_digest text, subject_digest text)
RETURNS TABLE(ip integer,subject integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT count(*) FILTER (WHERE metadata->>'ip'=ip_digest)::int,
    count(*) FILTER (WHERE metadata->>'subject'=subject_digest)::int
  FROM security_audit_events
  WHERE tenant_id IS NULL AND action=requested_action
    AND requested_action IN ('LOGIN_ATTEMPT','ACTIVATION_ATTEMPT')
    AND created_at>now()-interval '10 minutes'
$$;

CREATE OR REPLACE FUNCTION keen.invite_identity(address text, person text, digest text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
DECLARE account uuid;
BEGIN
  IF keen.tenant_context() IS NULL OR NOT (keen.is_platform_actor() OR keen.is_tenant_admin()) THEN
    RAISE EXCEPTION 'An administrator is required to invite an identity' USING ERRCODE='42501';
  END IF;
  INSERT INTO admin_users(email,full_name,activation_hash,activation_expires_at)
  VALUES(address,person,digest,now()+interval '24 hours') RETURNING id INTO account;
  RETURN account;
END
$$;

ALTER FUNCTION keen.is_platform_actor() OWNER TO keen_lookup;
ALTER FUNCTION keen.is_tenant_admin() OWNER TO keen_lookup;
ALTER FUNCTION keen.auth_attempt_counts(text,text,text) OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION keen.is_platform_actor(), keen.is_tenant_admin(), keen.auth_attempt_counts(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION keen.is_platform_actor(), keen.is_tenant_admin(), keen.auth_attempt_counts(text,text,text) TO keen_app;
GRANT SELECT (tenant_id, action, metadata, created_at) ON security_audit_events TO keen_lookup;

CREATE FUNCTION keen.guard_tenant_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,keen,pg_temp AS $$
BEGIN
  IF current_user='keen_app' AND NOT keen.is_platform_actor()
    AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.status IS DISTINCT FROM OLD.status OR NOT keen.is_tenant_admin()) THEN
    RAISE EXCEPTION 'Tenant changes require an authorized administrator' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION keen.guard_tenant_update() FROM PUBLIC;
CREATE TRIGGER tenant_update_authority BEFORE UPDATE ON keen.tenants
FOR EACH ROW EXECUTE FUNCTION keen.guard_tenant_update();

CREATE FUNCTION keen.check_ticket_initial_department() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,keen,pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM evaluations e JOIN departments d ON (d.tenant_id,d.id)=(e.tenant_id,e.department_id)
    WHERE (e.tenant_id,e.interaction_id,e.id,e.department_id)=(NEW.tenant_id,NEW.interaction_id,NEW.evaluation_id,NEW.department_id)
      AND e.decision='ESCALATE' AND d.is_active
  ) THEN
    RAISE EXCEPTION 'New ticket must use its escalation evaluation and active department' USING ERRCODE='23503';
  END IF;
  RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION keen.check_ticket_initial_department() FROM PUBLIC;
CREATE TRIGGER ticket_initial_department BEFORE INSERT ON keen.tickets
FOR EACH ROW EXECUTE FUNCTION keen.check_ticket_initial_department();

REVOKE UPDATE ON evaluations,evaluation_events,interactions FROM keen_worker;
GRANT UPDATE (lease_until,lease_token,processing_status,intent,scope,department_id,decision,priority,reason_codes,
  reason_message,contract_clauses,model_probabilities,factual_verification,completed_layer,completed_at,retry_instruction,
  latency_ms,node_trace,input_tokens,response,answer,conversation_history,source_evidence) ON evaluations TO keen_worker;
GRANT UPDATE (status,available_at,attempt_count,lease_until,lease_token,last_error,metrics,processed_at) ON evaluation_events TO keen_worker;
GRANT UPDATE (status,updated_at,question_hash,question,external_requester_id,content_purged_at) ON interactions TO keen_worker;
--> statement-breakpoint

CREATE POLICY "lookup_auth_attempts" ON "keen"."security_audit_events" AS PERMISSIVE FOR SELECT TO "keen_lookup" USING (tenant_id IS NULL AND action IN ('LOGIN_ATTEMPT','ACTIVATION_ATTEMPT'));--> statement-breakpoint
CREATE POLICY "tenant_creation_guard" ON "keen"."tenants" AS RESTRICTIVE FOR INSERT TO "keen_app" WITH CHECK (keen.is_platform_actor());--> statement-breakpoint
ALTER POLICY "platform_audit" ON "keen"."security_audit_events" TO keen_app USING (tenant_id IS NULL AND keen.is_platform_actor()) WITH CHECK (tenant_id IS NULL AND (keen.is_platform_actor() OR action IN ('LOGIN_ATTEMPT','ACTIVATION_ATTEMPT','LOGIN','PASSWORD_ACTIVATED')));--> statement-breakpoint
ALTER POLICY "platform_tenants" ON "keen"."tenants" TO keen_app USING (keen.is_platform_actor()) WITH CHECK (keen.is_platform_actor());
