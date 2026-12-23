
SET LOCAL search_path = keen, pg_catalog;
GRANT CREATE ON SCHEMA keen TO keen_lookup;
CREATE FUNCTION confirm_login(account uuid, verified_hash text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM admin_users WHERE id=account AND password_hash=verified_hash
      AND id=nullif(current_setting('keen.admin_id',true),'')::uuid AND status='ACTIVE' FOR SHARE
  )
$$;
ALTER FUNCTION confirm_login(uuid,text) OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION confirm_login(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_login(uuid,text) TO keen_app;

