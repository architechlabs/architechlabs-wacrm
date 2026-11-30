SELECT rbac_private.module_policies('deals_campaigns', 'deals', 'account_id', 'deals');
SELECT rbac_private.module_policies('deals_campaigns', 'broadcasts', 'account_id', 'campaigns');
SELECT rbac_private.module_policies('deals_campaigns', 'broadcast_recipients',
  '(SELECT b.account_id FROM public.broadcasts b WHERE b.id = broadcast_recipients.broadcast_id)',
  'campaigns', 'edit', 'edit', 'delete');
