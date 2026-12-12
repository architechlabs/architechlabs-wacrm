import { describe, it, expect } from 'vitest'
import { isGroupWebhookField, GROUP_WEBHOOK_FIELDS } from './group-webhook'

describe('group-webhook', () => {
  it('recognizes all 4 Meta Groups webhook fields', () => {
    for (const field of GROUP_WEBHOOK_FIELDS) {
      expect(isGroupWebhookField(field)).toBe(true)
    }
    expect(isGroupWebhookField('messages')).toBe(false)
    expect(isGroupWebhookField('account_update')).toBe(false)
  })
})
