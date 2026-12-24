import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';

vi.mock('@/hooks/use-permission', () => ({ usePermission: () => false }));
vi.mock('./draggable-call-card', () => ({
  DraggableCallCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { ActiveCallBar } from './active-call-bar';
import { voiceFailureLabel, type ActiveVoiceCall } from '@/hooks/use-voice-call';

function bar(state: 'ended' | 'rejected', failureCode: string) {
  const call = {
    id: 'run-1',
    state,
    failureCode,
    direction: 'outbound',
    contactName: 'Asha',
    toNumber: '+12025550100',
  } as unknown as ActiveVoiceCall;
  const noop = () => {};
  return renderToStaticMarkup(
    <ActiveCallBar
      call={call}
      muted={false}
      elapsedSeconds={0}
      recording={false}
      onToggleMute={noop}
      onToggleRecording={noop}
      onEndCall={noop}
      onDismiss={noop}
    />
  );
}

describe('why a WhatsApp call failed', () => {
  it.each(['ended', 'rejected'] as const)('names the reason on a %s call', (state) => {
    expect(bar(state, 'whatsapp_permission_required')).toContain('Calls not allowed by this person');
    expect(bar(state, 'whatsapp_payment_issue')).toContain('Meta payment problem');
    expect(bar(state, 'call_rejected')).toContain('Could not connect');
  });

  it('says what to do in the full message', () => {
    expect(voiceFailureLabel('whatsapp_permission_required')).toBe(
      'This person has not allowed calls from this WhatsApp number yet, so the call was not placed.'
    );
    expect(voiceFailureLabel('whatsapp_payment_issue')).toBe(
      'Meta refused the call because of a payment problem. Fix billing for this number in WhatsApp Manager.'
    );
  });
});
