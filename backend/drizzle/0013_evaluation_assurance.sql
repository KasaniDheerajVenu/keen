SET search_path TO keen, public;

ALTER TABLE interactions
  ADD COLUMN original_question_hash varchar(64),
  ADD COLUMN agent_id varchar(128),
  ADD COLUMN external_trace_id varchar(128);

ALTER TABLE evaluations
  ADD COLUMN admission jsonb,
  ADD COLUMN estimated_input_cost_usd numeric(24,12),
  ADD COLUMN estimated_output_cost_usd numeric(24,12),
  ADD COLUMN estimated_total_cost_usd numeric(24,12);

GRANT UPDATE (admission, estimated_input_cost_usd, estimated_output_cost_usd, estimated_total_cost_usd)
  ON evaluations TO keen_worker;
GRANT UPDATE (original_question_hash, agent_id, external_trace_id) ON interactions TO keen_worker;
