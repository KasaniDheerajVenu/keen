SET LOCAL search_path = keen, pg_catalog;
GRANT SELECT (tenant_id,latency_ms,input_tokens) ON evaluations TO keen_lookup;
GRANT CREATE ON SCHEMA keen TO keen_lookup;
CREATE OR REPLACE FUNCTION keen.platform_metrics(start_date date,end_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF NOT keen.is_platform_actor() THEN RETURN NULL; END IF;
  IF start_date IS NULL OR end_date IS NULL OR end_date < start_date OR end_date-start_date > 365 THEN
    RAISE EXCEPTION 'Invalid reporting period' USING ERRCODE='22023';
  END IF;
  WITH scoped AS (
    SELECT id,tenant_id,decision,latency_ms,input_tokens,created_at FROM evaluations
    WHERE processing_status='COMPLETED' AND created_at>=start_date AND created_at<end_date+1
  ), daily AS (
    SELECT (created_at AT TIME ZONE 'UTC')::date AS day,count(*)::int AS evaluations,
      count(*) FILTER(WHERE decision='RESOLVE')::int AS resolved,
      count(*) FILTER(WHERE decision='RETRY')::int AS retries,
      count(*) FILTER(WHERE decision='ESCALATE')::int AS escalated,
      percentile_cont(.95) WITHIN GROUP(ORDER BY latency_ms) AS p95_ms
    FROM scoped GROUP BY 1
  ), usage AS (
    SELECT t.id,t.name,count(s.id)::int AS evaluations FROM tenants t
    LEFT JOIN scoped s ON s.tenant_id=t.id GROUP BY t.id,t.name
    ORDER BY count(s.id) DESC,t.id LIMIT 25
  ), growth AS (
    SELECT (created_at AT TIME ZONE 'UTC')::date AS day,count(*)::int AS organizations
    FROM tenants WHERE created_at>=start_date AND created_at<end_date+1 GROUP BY 1
  ) SELECT jsonb_build_object(
    'tenants',(SELECT count(*) FROM tenants),'activeTenants',(SELECT count(*) FROM tenants WHERE status='ACTIVE'),
    'assistants',(SELECT count(*) FROM assistants),'evaluations',count(*),
    'resolved',count(*) FILTER(WHERE decision='RESOLVE'),'retries',count(*) FILTER(WHERE decision='RETRY'),
    'escalated',count(*) FILTER(WHERE decision='ESCALATE'),
    'p50_ms',percentile_cont(.5) WITHIN GROUP(ORDER BY latency_ms),
    'p95_ms',percentile_cont(.95) WITHIN GROUP(ORDER BY latency_ms),
    'p99_ms',percentile_cont(.99) WITHIN GROUP(ORDER BY latency_ms),
    'reportedInputTokens',sum(input_tokens),'usageReported',count(input_tokens),
    'trend',coalesce((SELECT jsonb_agg(to_jsonb(daily) ORDER BY day) FROM daily),'[]'::jsonb),
    'organizations',coalesce((SELECT jsonb_agg(to_jsonb(usage)) FROM usage),'[]'::jsonb),
    'growth',coalesce((SELECT jsonb_agg(to_jsonb(growth) ORDER BY day) FROM growth),'[]'::jsonb)
  ) INTO result FROM scoped;
  RETURN result;
END
$$;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON FUNCTION keen.platform_metrics(date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION keen.platform_metrics(date,date) TO keen_app;
