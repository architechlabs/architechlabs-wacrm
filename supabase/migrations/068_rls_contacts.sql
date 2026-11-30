SELECT rbac_private.module_policies('contacts', 'contacts', 'account_id', 'contacts');
SELECT rbac_private.module_policies('contacts', 'contact_notes', 'account_id', 'contacts', 'edit', 'edit', 'edit');
SELECT rbac_private.module_policies('contacts', 'contact_tags',
  '(SELECT c.account_id FROM public.contacts c JOIN public.tags t ON t.id = contact_tags.tag_id AND t.account_id = c.account_id WHERE c.id = contact_tags.contact_id)',
  'contacts', 'edit', 'edit', 'edit');
SELECT rbac_private.module_policies('contacts', 'contact_custom_values',
  '(SELECT c.account_id FROM public.contacts c JOIN public.custom_fields f ON f.id = contact_custom_values.custom_field_id AND f.account_id = c.account_id WHERE c.id = contact_custom_values.contact_id)',
  'contacts', 'edit', 'edit', 'edit');
