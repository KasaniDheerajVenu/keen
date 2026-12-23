
SET LOCAL search_path = keen, pg_catalog;
CREATE POLICY lookup_aggregate ON evaluations FOR SELECT TO keen_lookup USING (true);
GRANT SELECT (id,decision,created_at,processing_status) ON evaluations TO keen_lookup;
GRANT CREATE ON SCHEMA keen TO keen_lookup;
CREATE FUNCTION platform_metrics(start_date date,end_date date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
  SELECT jsonb_build_object('tenants',(SELECT count(*) FROM tenants),
    'activeTenants',(SELECT count(*) FROM tenants WHERE status='ACTIVE'),
    'evaluations',count(id),'resolved',count(id) FILTER(WHERE decision='RESOLVE'),
    'retries',count(id) FILTER(WHERE decision='RETRY'),'escalated',count(id) FILTER(WHERE decision='ESCALATE'))
  FROM evaluations WHERE processing_status='COMPLETED' AND created_at>=start_date AND created_at<end_date+1
    AND current_setting('keen.platform',true)='true'
    AND EXISTS (SELECT 1 FROM admin_users WHERE id=nullif(current_setting('keen.admin_id',true),'')::uuid
      AND is_platform_admin AND status='ACTIVE')
$$;
ALTER FUNCTION platform_metrics(date,date) OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION platform_metrics(date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_metrics(date,date) TO keen_app;

