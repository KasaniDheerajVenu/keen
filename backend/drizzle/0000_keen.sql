
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keen_app') THEN
    CREATE ROLE keen_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keen_worker') THEN
    CREATE ROLE keen_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keen_lookup') THEN
    CREATE ROLE keen_lookup NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT keen_lookup TO %I', current_user);
END
$roles$;

CREATE SCHEMA keen;
SET LOCAL search_path = keen, pg_catalog;
GRANT USAGE ON SCHEMA keen TO keen_app, keen_worker, keen_lookup;

CREATE TYPE tenant_status AS ENUM ('ACTIVE','SUSPENDED','INACTIVE');
CREATE TYPE membership_role AS ENUM ('TENANT_ADMIN','DEPARTMENT_ADMIN');
CREATE TYPE account_status AS ENUM ('INVITED','ACTIVE','DISABLED');
CREATE TYPE department_access AS ENUM ('VIEW','MANAGE');
CREATE TYPE decision AS ENUM ('RESOLVE','RETRY','ESCALATE');
CREATE TYPE priority AS ENUM ('NORMAL','HIGH','CRITICAL');
CREATE TYPE ticket_status AS ENUM ('OPEN','IN_PROGRESS','RESOLVED','CLOSED');
CREATE TYPE ticket_event_type AS ENUM ('CREATED','ASSIGNED','REASSIGNED','NOTE_ADDED','STATUS_CHANGED','RESOLVED','CLOSED','REOPENED');
CREATE TYPE interaction_status AS ENUM ('PENDING','RETRY_PENDING','RESOLVED','ESCALATED');
CREATE TYPE processing_status AS ENUM ('PENDING','COMPLETED','FAILED');
CREATE TYPE job_status AS ENUM ('PENDING','PROCESSING','COMPLETED','FAILED');
CREATE TYPE verification AS ENUM ('NOT_EVALUATED','SUPPORTED','CONTRADICTED','UNCERTAIN');
CREATE TYPE answer_scope AS ENUM ('GENERAL','CONTEXTUAL','PERSONAL','UNKNOWN');

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(150) NOT NULL,
  slug varchar(100) NOT NULL UNIQUE,
  status tenant_status NOT NULL DEFAULT 'INACTIVE',
  settings jsonb NOT NULL DEFAULT '{}',
  config_version integer NOT NULL DEFAULT 1 CHECK (config_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code varchar(50) NOT NULL,
  name varchar(100) NOT NULL,
  description varchar(1500) NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  is_safety_destination boolean NOT NULL DEFAULT false,
  is_sensitive boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,code),
  CHECK (NOT is_safety_destination OR is_sensitive),
  CHECK (is_active OR NOT (is_default OR is_safety_destination))
);
CREATE UNIQUE INDEX one_default_department ON departments(tenant_id) WHERE is_default;
CREATE UNIQUE INDEX one_safety_department ON departments(tenant_id) WHERE is_safety_destination;

CREATE TABLE admin_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(255) NOT NULL UNIQUE CHECK (email = lower(email)),
  full_name varchar(150) NOT NULL,
  password_hash text,
  is_platform_admin boolean NOT NULL DEFAULT false,
  status account_status NOT NULL DEFAULT 'INVITED',
  activation_hash text UNIQUE,
  activation_expires_at timestamptz,
  email_verified_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'ACTIVE' OR password_hash IS NOT NULL)
);

CREATE TABLE admin_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  admin_user_id uuid NOT NULL REFERENCES admin_users(id),
  role membership_role NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  created_by_admin_id uuid REFERENCES admin_users(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,admin_user_id),
  UNIQUE (tenant_id,id,admin_user_id)
);
CREATE INDEX memberships_user ON admin_memberships(admin_user_id);

CREATE TABLE department_grants (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  department_id uuid NOT NULL,
  access_level department_access NOT NULL,
  created_by_admin_id uuid REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,membership_id,department_id),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES admin_memberships(tenant_id,id),
  FOREIGN KEY (tenant_id,department_id) REFERENCES departments(tenant_id,id)
);

CREATE TABLE admin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  admin_user_id uuid NOT NULL REFERENCES admin_users(id),
  membership_id uuid,
  refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tenant_id IS NULL) = (membership_id IS NULL)),
  FOREIGN KEY (tenant_id,membership_id,admin_user_id) REFERENCES admin_memberships(tenant_id,id,admin_user_id)
);
CREATE INDEX sessions_user ON admin_sessions(admin_user_id);

CREATE TABLE assistants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code varchar(100) NOT NULL,
  name varchar(150) NOT NULL,
  description varchar(1500) NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,code),
  FOREIGN KEY (tenant_id,created_by_membership_id) REFERENCES admin_memberships(tenant_id,id)
);
CREATE TABLE assistant_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  assistant_id uuid NOT NULL,
  key_prefix varchar(50) NOT NULL UNIQUE,
  secret_hash text NOT NULL,
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['evaluation:create','evaluation:read']),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  created_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,assistant_id,id),
  FOREIGN KEY (tenant_id,assistant_id) REFERENCES assistants(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by_membership_id) REFERENCES admin_memberships(tenant_id,id)
);

CREATE TABLE conversation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  assistant_id uuid NOT NULL,
  external_session_id varchar(255) NOT NULL,
  external_requester_id varchar(255),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,assistant_id,id),
  UNIQUE (tenant_id,assistant_id,external_session_id),
  FOREIGN KEY (tenant_id,assistant_id) REFERENCES assistants(tenant_id,id)
);
CREATE TABLE interactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  assistant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  question text NOT NULL,
  question_hash varchar(64),
  external_requester_id varchar(255),
  status interaction_status NOT NULL DEFAULT 'PENDING',
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries integer NOT NULL CHECK (max_retries BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,assistant_id,id),
  FOREIGN KEY (tenant_id,assistant_id,session_id) REFERENCES conversation_sessions(tenant_id,assistant_id,id)
);
CREATE INDEX interactions_session ON interactions(tenant_id,session_id,created_at);
CREATE INDEX interactions_question ON interactions(tenant_id,question_hash,created_at);

CREATE TABLE evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  assistant_id uuid NOT NULL,
  interaction_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  request_id varchar(255) NOT NULL,
  request_fingerprint varchar(64) NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number >= 0),
  answer text NOT NULL,
  conversation_history jsonb NOT NULL DEFAULT '[]',
  source_evidence jsonb NOT NULL DEFAULT '[]',
  processing_status processing_status NOT NULL DEFAULT 'PENDING',
  lease_until timestamptz NOT NULL,
  lease_token uuid NOT NULL,
  intent varchar(100),
  scope answer_scope,
  department_id uuid,
  decision decision,
  priority priority,
  reason_codes jsonb,
  reason_message text,
  contract_clauses jsonb,
  model_probabilities jsonb,
  factual_verification verification,
  completed_layer smallint CHECK (completed_layer = 6),
  evaluator_version varchar(100) NOT NULL,
  policy_version integer NOT NULL,
  policy_snapshot jsonb NOT NULL,
  retry_instruction text,
  latency_ms integer CHECK (latency_ms >= 0),
  node_trace jsonb,
  input_tokens integer CHECK (input_tokens >= 0),
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,assistant_id,request_id),
  UNIQUE (tenant_id,interaction_id,attempt_number),
  UNIQUE (tenant_id,interaction_id,id,decision),
  FOREIGN KEY (tenant_id,assistant_id,interaction_id) REFERENCES interactions(tenant_id,assistant_id,id),
  FOREIGN KEY (tenant_id,assistant_id,credential_id) REFERENCES assistant_credentials(tenant_id,assistant_id,id),
  FOREIGN KEY (tenant_id,department_id) REFERENCES departments(tenant_id,id),
  CHECK ((processing_status = 'COMPLETED') = (decision IS NOT NULL)),
  CHECK (processing_status <> 'COMPLETED' OR
    (priority IS NOT NULL AND reason_codes IS NOT NULL AND reason_message IS NOT NULL
     AND completed_at IS NOT NULL AND completed_layer IS NOT NULL AND response IS NOT NULL))
);
CREATE INDEX evaluations_recent ON evaluations(tenant_id,created_at DESC);
CREATE INDEX evaluations_recovery ON evaluations(tenant_id,lease_until) WHERE processing_status = 'PENDING';

CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  ticket_number varchar(50) NOT NULL,
  interaction_id uuid NOT NULL,
  evaluation_id uuid NOT NULL,
  triggering_decision decision NOT NULL DEFAULT 'ESCALATE' CHECK (triggering_decision = 'ESCALATE'),
  department_id uuid NOT NULL,
  assigned_to_membership_id uuid,
  title varchar(255) NOT NULL,
  priority priority NOT NULL,
  status ticket_status NOT NULL DEFAULT 'OPEN',
  created_by_type text NOT NULL DEFAULT 'SYSTEM' CHECK (created_by_type = 'SYSTEM'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  resolution_summary text,
  resolved_by_membership_id uuid,
  closed_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  closed_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,ticket_number),
  UNIQUE (tenant_id,interaction_id),
  FOREIGN KEY (tenant_id,interaction_id,evaluation_id,triggering_decision)
    REFERENCES evaluations(tenant_id,interaction_id,id,decision),
  FOREIGN KEY (tenant_id,department_id) REFERENCES departments(tenant_id,id),
  FOREIGN KEY (tenant_id,assigned_to_membership_id) REFERENCES admin_memberships(tenant_id,id),
  FOREIGN KEY (tenant_id,resolved_by_membership_id) REFERENCES admin_memberships(tenant_id,id),
  FOREIGN KEY (tenant_id,closed_by_membership_id) REFERENCES admin_memberships(tenant_id,id),
  CHECK (status NOT IN ('RESOLVED','CLOSED') OR
    (resolved_at IS NOT NULL AND resolved_by_membership_id IS NOT NULL AND nullif(btrim(resolution_summary),'') IS NOT NULL)),
  CHECK (status <> 'CLOSED' OR (closed_at IS NOT NULL AND closed_by_membership_id IS NOT NULL))
);
CREATE INDEX tickets_worklist ON tickets(tenant_id,department_id,status,created_at DESC);
CREATE INDEX tickets_assignee ON tickets(tenant_id,assigned_to_membership_id,status);

CREATE TABLE ticket_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  ticket_id uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('SYSTEM','ADMIN')),
  actor_membership_id uuid,
  event_type ticket_event_type NOT NULL,
  note text,
  previous_values jsonb NOT NULL DEFAULT '{}',
  new_values jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK ((actor_type = 'ADMIN') = (actor_membership_id IS NOT NULL)),
  CHECK (event_type NOT IN ('RESOLVED','REOPENED','NOTE_ADDED') OR nullif(btrim(note),'') IS NOT NULL),
  FOREIGN KEY (tenant_id,ticket_id) REFERENCES tickets(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_membership_id) REFERENCES admin_memberships(tenant_id,id)
);
CREATE INDEX ticket_events_history ON ticket_events(tenant_id,ticket_id,created_at,id);
CREATE UNIQUE INDEX ticket_created_once ON ticket_events(tenant_id,ticket_id) WHERE event_type = 'CREATED';

CREATE TABLE evaluation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  evaluation_id uuid NOT NULL,
  event_type text NOT NULL DEFAULT 'EVALUATION_COMPLETED' CHECK (event_type = 'EVALUATION_COMPLETED'),
  status job_status NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  last_error text,
  metrics jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,evaluation_id,event_type),
  FOREIGN KEY (tenant_id,evaluation_id) REFERENCES evaluations(tenant_id,id)
);
CREATE INDEX evaluation_events_pending ON evaluation_events(tenant_id,available_at) WHERE status = 'PENDING';
CREATE INDEX evaluation_events_lease ON evaluation_events(tenant_id,lease_until) WHERE status = 'PROCESSING';

CREATE TABLE security_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  actor_type text NOT NULL CHECK (actor_type IN ('ADMIN','SERVICE','SYSTEM')),
  actor_id uuid,
  action varchar(100) NOT NULL,
  resource_type varchar(100) NOT NULL,
  resource_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS','DENIED','FAILURE')),
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id)
);
CREATE INDEX security_audit_recent ON security_audit_events(tenant_id,created_at DESC);

CREATE FUNCTION tenant_context() RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('keen.tenant_id',true),'')::uuid $$;

DO $policies$
DECLARE entity text;
BEGIN
  FOREACH entity IN ARRAY ARRAY['departments','admin_memberships','department_grants',
    'assistants','assistant_credentials','conversation_sessions','interactions','evaluations',
    'tickets','ticket_events','evaluation_events','security_audit_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',entity);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',entity);
    EXECUTE format('CREATE POLICY tenant_scope ON %I TO keen_app,keen_worker USING (tenant_id = keen.tenant_context()) WITH CHECK (tenant_id = keen.tenant_context())',entity);
  END LOOP;
END
$policies$;
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tenants TO keen_app,keen_worker USING (id = keen.tenant_context());
CREATE POLICY platform_tenants ON tenants TO keen_app
  USING (current_setting('keen.platform',true) = 'true')
  WITH CHECK (current_setting('keen.platform',true) = 'true');
CREATE POLICY platform_audit ON security_audit_events TO keen_app
  USING (tenant_id IS NULL AND current_setting('keen.platform',true) = 'true');

ALTER TABLE admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_users FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_scope ON admin_users TO keen_app
  USING (id = nullif(current_setting('keen.admin_id',true),'')::uuid
    OR EXISTS (SELECT 1 FROM admin_memberships m WHERE m.admin_user_id = admin_users.id));
ALTER TABLE admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY session_scope ON admin_sessions TO keen_app
  USING (admin_user_id = nullif(current_setting('keen.admin_id',true),'')::uuid)
  WITH CHECK (admin_user_id = nullif(current_setting('keen.admin_id',true),'')::uuid);

GRANT SELECT ON tenants,departments,admin_memberships,department_grants,assistants,assistant_credentials,
  conversation_sessions,interactions,evaluations,tickets,ticket_events,evaluation_events,security_audit_events TO keen_app;
GRANT SELECT (id,email,full_name,status,is_platform_admin) ON admin_users TO keen_app;
GRANT UPDATE (last_login_at) ON admin_users TO keen_app;
GRANT INSERT,UPDATE ON tenants,departments,admin_memberships,department_grants,assistants,assistant_credentials,
  conversation_sessions,interactions,evaluations,admin_sessions TO keen_app;
GRANT DELETE ON department_grants TO keen_app;
GRANT SELECT ON admin_sessions TO keen_app;
GRANT INSERT ON tickets,ticket_events,evaluation_events,security_audit_events TO keen_app;
GRANT UPDATE (department_id,assigned_to_membership_id,status,version,resolution_summary,
  resolved_by_membership_id,closed_by_membership_id,updated_at,resolved_at,closed_at) ON tickets TO keen_app;
GRANT SELECT ON tenants,departments,interactions,evaluations,tickets,evaluation_events TO keen_worker;
GRANT UPDATE ON evaluations,evaluation_events,interactions TO keen_worker;
GRANT INSERT ON tickets,ticket_events,evaluation_events TO keen_worker;

-- Pre-authentication access is available solely through fixed functions.
CREATE POLICY lookup_users ON admin_users TO keen_lookup USING (true) WITH CHECK (true);
CREATE POLICY lookup_sessions ON admin_sessions TO keen_lookup USING (true);
CREATE POLICY lookup_memberships ON admin_memberships TO keen_lookup USING (true);
CREATE POLICY lookup_tenants ON tenants TO keen_lookup USING (true);
CREATE POLICY lookup_credentials ON assistant_credentials TO keen_lookup USING (true);
CREATE POLICY lookup_assistants ON assistants TO keen_lookup USING (true);
GRANT SELECT,INSERT,UPDATE ON admin_users TO keen_lookup;
GRANT SELECT,UPDATE ON admin_sessions TO keen_lookup;
GRANT SELECT ON admin_memberships,tenants,assistant_credentials,assistants TO keen_lookup;
GRANT CREATE ON SCHEMA keen TO keen_lookup;

CREATE FUNCTION lookup_credential(prefix text, digest text, requested_scope text)
RETURNS TABLE(tenant_id uuid,assistant_id uuid,credential_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$
  SELECT c.tenant_id,c.assistant_id,c.id FROM assistant_credentials c
  JOIN assistants a ON (a.tenant_id,a.id)=(c.tenant_id,c.assistant_id)
  JOIN tenants t ON t.id=c.tenant_id
  WHERE c.key_prefix=prefix AND c.secret_hash=digest AND requested_scope=ANY(c.scopes)
    AND c.status='ACTIVE' AND c.expires_at>now() AND a.status='ACTIVE' AND t.status='ACTIVE'
$$;
CREATE FUNCTION login_identity(address text)
RETURNS TABLE(id uuid,password_hash text,is_platform_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$ SELECT u.id,u.password_hash,u.is_platform_admin FROM admin_users u WHERE u.email=address AND u.status='ACTIVE' $$;

CREATE FUNCTION membership_choices(account uuid)
RETURNS TABLE(tenant_id uuid,membership_id uuid,name varchar,role keen.membership_role)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$
  SELECT m.tenant_id,m.id,t.name,m.role FROM admin_memberships m JOIN tenants t ON t.id=m.tenant_id
  JOIN admin_users u ON u.id=m.admin_user_id
  WHERE m.admin_user_id=account AND account=nullif(current_setting('keen.admin_id',true),'')::uuid
    AND m.status='ACTIVE' AND t.status='ACTIVE' AND u.status='ACTIVE'
  ORDER BY t.name,t.id
$$;

CREATE FUNCTION refresh_identity(session uuid,digest text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$
  SELECT s.admin_user_id FROM admin_sessions s JOIN admin_users u ON u.id=s.admin_user_id
  WHERE s.id=session AND s.refresh_token_hash=digest AND s.expires_at>now()
    AND s.revoked_at IS NULL AND u.status='ACTIVE'
$$;

CREATE FUNCTION invite_identity(address text, person text, digest text) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$
  INSERT INTO admin_users(email,full_name,activation_hash,activation_expires_at)
  VALUES(address,person,digest,now()+interval '24 hours') RETURNING id
$$;
CREATE FUNCTION redeem_identity(digest text, hashed_password text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$
DECLARE account uuid;
BEGIN
  UPDATE admin_users SET password_hash=hashed_password,status='ACTIVE',activation_hash=NULL,
    activation_expires_at=NULL,email_verified_at=coalesce(email_verified_at,now()),updated_at=now()
  WHERE activation_hash=digest AND activation_expires_at>now() AND status IN ('INVITED','ACTIVE')
  RETURNING id INTO account;
  UPDATE admin_sessions SET revoked_at=now() WHERE admin_user_id=account AND revoked_at IS NULL;
  RETURN account;
END
$$;
CREATE FUNCTION worker_tenants() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog,keen,pg_temp
AS $$ SELECT id FROM tenants ORDER BY id $$;

ALTER FUNCTION lookup_credential(text,text,text) OWNER TO keen_lookup;
ALTER FUNCTION login_identity(text) OWNER TO keen_lookup;
ALTER FUNCTION membership_choices(uuid) OWNER TO keen_lookup;
ALTER FUNCTION refresh_identity(uuid,text) OWNER TO keen_lookup;
ALTER FUNCTION invite_identity(text,text,text) OWNER TO keen_lookup;
ALTER FUNCTION redeem_identity(text,text) OWNER TO keen_lookup;
ALTER FUNCTION worker_tenants() OWNER TO keen_lookup;
REVOKE CREATE ON SCHEMA keen FROM keen_lookup;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA keen FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_context() TO keen_app,keen_worker,keen_lookup;
GRANT EXECUTE ON FUNCTION lookup_credential(text,text,text),login_identity(text),membership_choices(uuid),
  refresh_identity(uuid,text),invite_identity(text,text,text),redeem_identity(text,text) TO keen_app;
GRANT EXECUTE ON FUNCTION worker_tenants() TO keen_worker;

