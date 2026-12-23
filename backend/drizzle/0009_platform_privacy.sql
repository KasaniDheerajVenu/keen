SET LOCAL search_path = keen, pg_catalog;
GRANT CREATE ON SCHEMA keen TO keen_lookup;
CREATE OR REPLACE FUNCTION keen.platform_metrics(start_date date,end_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
BEGIN
  IF NOT keen.is_platform_actor() THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'tenants',(SELECT count(*) FROM tenants),
    'activeTenants',(SELECT count(*) FROM tenants WHERE status='ACTIVE'),
    'suspendedTenants',(SELECT count(*) FROM tenants WHERE status='SUSPENDED'),
    'assistants',(SELECT count(*) FROM assistants)
  );
END
$$;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION keen.platform_metrics(date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION keen.platform_metrics(date,date) TO keen_app;
