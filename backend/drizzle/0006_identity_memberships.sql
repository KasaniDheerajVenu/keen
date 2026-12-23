SET LOCAL search_path = keen, pg_catalog;
GRANT CREATE ON SCHEMA keen TO keen_lookup;

CREATE FUNCTION provision_identity(address text, person text, activation_digest text)
RETURNS TABLE(account_id uuid, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
DECLARE new_id uuid;
BEGIN
  IF keen.tenant_context() IS NULL OR NOT (keen.is_platform_actor() OR keen.is_tenant_admin()) THEN
    RAISE EXCEPTION 'Tenant administration required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO keen.admin_users(email,full_name,activation_hash,activation_expires_at)
    VALUES(address,person,activation_digest,now()+interval '24 hours')
    ON CONFLICT(email) DO NOTHING RETURNING id INTO new_id;
  IF new_id IS NOT NULL THEN
    RETURN QUERY SELECT new_id,true;
  ELSE
    RETURN QUERY SELECT u.id,false FROM keen.admin_users u
      WHERE u.email=address AND u.status IN ('ACTIVE','INVITED');
  END IF;
END
$$;

CREATE FUNCTION authenticate_credential(prefix text, digest text, requested_scope text)
RETURNS TABLE(tenant_id uuid,assistant_id uuid,credential_id uuid,scopes text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT c.tenant_id,c.assistant_id,c.id,c.scopes
  FROM keen.lookup_credential(prefix,digest,requested_scope) a
  JOIN keen.assistant_credentials c ON (c.tenant_id,c.assistant_id,c.id)=(a.tenant_id,a.assistant_id,a.credential_id)
$$;

CREATE OR REPLACE FUNCTION confirm_login(account uuid, verified_hash text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM keen.admin_users WHERE id=account AND password_hash=verified_hash
      AND id=nullif(current_setting('keen.admin_id',true),'')::uuid AND status='ACTIVE' FOR NO KEY UPDATE
  )
$$;

ALTER FUNCTION provision_identity(text,text,text) OWNER TO keen_lookup;
ALTER FUNCTION authenticate_credential(text,text,text) OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION provision_identity(text,text,text),authenticate_credential(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provision_identity(text,text,text),authenticate_credential(text,text,text) TO keen_app;
