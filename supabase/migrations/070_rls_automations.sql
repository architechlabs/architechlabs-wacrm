SELECT rbac_private.module_policies('automations', 'automations', 'account_id', 'automations');
SELECT rbac_private.module_policies('automations', 'automation_steps',
  '(SELECT a.account_id FROM public.automations a WHERE a.id = automation_steps.automation_id)', 'automations', 'edit', 'edit', 'edit');
SELECT rbac_private.module_policies('automations', 'flows', 'account_id', 'automations');
SELECT rbac_private.module_policies('automations', 'flow_nodes',
  '(SELECT f.account_id FROM public.flows f WHERE f.id = flow_nodes.flow_id)', 'automations', 'edit', 'edit', 'edit');
SELECT rbac_private.install('automations', 'automation_logs', 'public.has_permission(account_id, ''automations.view'')', 'false', 'false', 'false');
SELECT rbac_private.install('automations', 'automation_pending_executions', 'public.has_permission(account_id, ''automations.view'')', 'false', 'false', 'false');
SELECT rbac_private.install('automations', 'flow_runs', 'public.has_permission(account_id, ''automations.view'')', 'false', 'false', 'false');
SELECT rbac_private.install('automations', 'flow_run_events',
  'EXISTS (SELECT 1 FROM public.flow_runs r WHERE r.id = flow_run_events.flow_run_id AND public.has_permission(r.account_id, ''automations.view''))', 'false', 'false', 'false');
