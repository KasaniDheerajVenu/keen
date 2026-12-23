
SET LOCAL search_path = keen, pg_catalog;
GRANT CREATE ON SCHEMA keen TO keen_lookup;
CREATE FUNCTION revoke_membership_sessions(tenant uuid, membership uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$
  UPDATE admin_sessions SET revoked_at=now()
  WHERE tenant_id=tenant AND membership_id=membership AND revoked_at IS NULL
    AND tenant=keen.tenant_context()
    AND EXISTS (SELECT 1 FROM admin_memberships
      WHERE tenant_id=tenant AND admin_user_id=nullif(current_setting('keen.admin_id',true),'')::uuid
        AND role='TENANT_ADMIN' AND status='ACTIVE')
$$;
ALTER FUNCTION revoke_membership_sessions(uuid,uuid) OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION revoke_membership_sessions(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION revoke_membership_sessions(uuid,uuid) TO keen_app;
CREATE INDEX auth_audit_recent ON security_audit_events(action,created_at DESC) WHERE tenant_id IS NULL;
CREATE INDEX evaluations_quota ON evaluations(tenant_id,lease_until,created_at);

