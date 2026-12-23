SET search_path TO keen, public;

-- Provisioning (npm run db:provision) runs as the database owner, the same login that runs migrations.
-- Every table uses FORCE ROW LEVEL SECURITY, so on managed hosts where the owner is not a superuser
-- (Render, Neon, RDS, Supabase) the owner is denied unless a policy names it. The owner can already
-- turn row security off on its own tables, so these policies give it nothing new; they only let the
-- provisioning script work without doing that. Application logins (keen_api, keen_jobs) are not covered.
CREATE POLICY owner_provisioning ON admin_users TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY owner_provisioning ON admin_sessions TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY owner_provisioning_audit ON security_audit_events FOR INSERT TO CURRENT_USER
  WITH CHECK (tenant_id IS NULL AND actor_type = 'SYSTEM'
    AND action IN ('PLATFORM_BOOTSTRAPPED','PASSWORD_RESET_INITIATED','ACCOUNT_DISABLED'));
