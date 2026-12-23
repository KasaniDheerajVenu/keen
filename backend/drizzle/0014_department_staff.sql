ALTER TYPE keen.membership_role ADD VALUE IF NOT EXISTS 'STAFF';

GRANT SELECT (tenant_id, membership_id, department_id, access_level) ON keen.department_grants TO keen_lookup;
CREATE POLICY staff_invitation_department_scope ON keen.department_grants FOR SELECT TO keen_lookup
  USING (tenant_id = keen.tenant_context());
GRANT CREATE ON SCHEMA keen TO keen_lookup;

CREATE FUNCTION keen.provision_staff_identity(address text, person text, activation_digest text, department uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
DECLARE account uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM keen.admin_memberships m
    JOIN keen.admin_users u ON u.id=m.admin_user_id AND u.status='ACTIVE'
    JOIN keen.tenants org ON org.id=m.tenant_id AND org.status='ACTIVE'
    JOIN keen.department_grants g ON g.tenant_id=m.tenant_id AND g.membership_id=m.id
    WHERE m.tenant_id=keen.tenant_context()
      AND m.admin_user_id=nullif(current_setting('keen.admin_id',true),'')::uuid
      AND m.status='ACTIVE' AND m.role='DEPARTMENT_ADMIN'
      AND g.department_id=department AND g.access_level='MANAGE'
  ) THEN
    RAISE EXCEPTION 'Department management required' USING ERRCODE='42501';
  END IF;
  INSERT INTO keen.admin_users(email,full_name,activation_hash,activation_expires_at)
    VALUES(address,person,activation_digest,now()+interval '24 hours')
    ON CONFLICT(email) DO NOTHING RETURNING id INTO account;
  RETURN account;
END
$$;

ALTER FUNCTION keen.provision_staff_identity(text,text,text,uuid) OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE ALL ON FUNCTION keen.provision_staff_identity(text,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION keen.provision_staff_identity(text,text,text,uuid) TO keen_app;
