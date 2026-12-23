SET search_path TO keen, public;

-- Phase 23: tone and routing explainability on live evaluations.
ALTER TABLE evaluations
  ADD COLUMN conversation_tone varchar(16) CHECK (conversation_tone IN ('FUN','SERIOUS','NORMAL')),
  ADD COLUMN routing_source varchar(40);
GRANT UPDATE (conversation_tone, routing_source) ON evaluations TO keen_worker;
CREATE INDEX evaluations_tone ON evaluations (tenant_id, conversation_tone, created_at DESC) WHERE conversation_tone IS NOT NULL;

-- Operator playground runs feed analytics without creating interactions or tickets.
CREATE TABLE playground_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  assistant_id uuid,
  admin_user_id uuid NOT NULL,
  agent_id varchar(128),
  question text NOT NULL,
  decision decision NOT NULL,
  intent varchar(100),
  conversation_tone varchar(16) CHECK (conversation_tone IN ('FUN','SERIOUS','NORMAL')),
  reason_codes jsonb NOT NULL DEFAULT '[]',
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  input_tokens integer,
  output_tokens integer,
  estimated_input_cost_usd numeric(24,12),
  estimated_output_cost_usd numeric(24,12),
  estimated_total_cost_usd numeric(24,12),
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, assistant_id) REFERENCES assistants(tenant_id, id)
);
CREATE INDEX playground_evaluations_recent ON playground_evaluations (tenant_id, created_at DESC);
ALTER TABLE playground_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE playground_evaluations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON playground_evaluations TO keen_app,keen_worker
  USING (tenant_id = keen.tenant_context()) WITH CHECK (tenant_id = keen.tenant_context());
GRANT SELECT, INSERT ON playground_evaluations TO keen_app;
GRANT SELECT ON playground_evaluations TO keen_worker;
