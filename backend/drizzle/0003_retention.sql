
SET LOCAL search_path = keen, pg_catalog;
ALTER TABLE interactions ADD COLUMN content_purged_at timestamptz;
CREATE INDEX interactions_retention ON interactions(tenant_id,updated_at)
  WHERE content_purged_at IS NULL AND status IN ('RESOLVED','ESCALATED');

CREATE FUNCTION enforce_tenant_routes() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog,keen,pg_temp AS $$
DECLARE organization uuid;
BEGIN
  IF TG_TABLE_NAME = 'tenants' THEN
    organization := NEW.id;
  ELSE
    organization := coalesce(NEW.tenant_id,OLD.tenant_id);
  END IF;
  IF EXISTS (SELECT 1 FROM tenants WHERE id=organization AND status='ACTIVE')
    AND NOT (
      EXISTS (SELECT 1 FROM departments WHERE tenant_id=organization AND is_default AND is_active)
      AND EXISTS (SELECT 1 FROM departments WHERE tenant_id=organization AND is_safety_destination AND is_active AND is_sensitive)
    )
  THEN
    RAISE EXCEPTION 'Active tenant requires default and safety destinations' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION enforce_tenant_routes() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER tenant_requires_routes AFTER INSERT OR UPDATE OF status ON tenants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_tenant_routes();
CREATE CONSTRAINT TRIGGER departments_preserve_routes AFTER INSERT OR UPDATE OR DELETE ON departments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_tenant_routes();

