import { describe, it, expect, vi, beforeEach } from 'vitest';

const chain = {
  update: vi.fn(),
  in: vi.fn(),
  is: vi.fn(),
  lt: vi.fn(),
  result: { error: null as null | { message: string }, count: 0 as number | null },
};

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    from: vi.fn(() => chain),
  })),
}));

import { sweepVoiceCallZombies, VOICE_CALL_ZOMBIE_AGE_MS } from './sweep-voice-calls';

describe('sweepVoiceCallZombies', () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test',
    SUPABASE_SERVICE_ROLE_KEY: 'key',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    chain.result.error = null;
    chain.result.count = 0;
    chain.update.mockReturnValue(chain);
    chain.in.mockReturnValue(chain);
    chain.is.mockReturnValue(chain);
    chain.lt.mockResolvedValue(chain.result);
  });

  it('no-ops when Supabase env is missing', async () => {
    expect(await sweepVoiceCallZombies({})).toEqual({ swept: 0 });
    expect(chain.update).not.toHaveBeenCalled();
  });

  it('ends pre-answer rows older than the zombie threshold only', async () => {
    const now = new Date('2024-01-01T12:00:00Z').getTime();
    chain.result.count = 3;
    const { swept } = await sweepVoiceCallZombies(env, now);

    expect(swept).toBe(3);
    expect(chain.update).toHaveBeenCalledWith(
      {
        state: 'ended',
        ended_at: new Date(now).toISOString(),
        updated_at: new Date(now).toISOString(),
      },
      { count: 'exact' }
    );
    expect(chain.in).toHaveBeenCalledWith('state', [
      'queued',
      'requesting',
      'ringing',
      'uncertain',
    ]);
    expect(chain.is).toHaveBeenCalledWith('ended_at', null);
    expect(chain.lt).toHaveBeenCalledWith(
      'created_at',
      new Date(now - VOICE_CALL_ZOMBIE_AGE_MS).toISOString()
    );
  });

  it('throws a descriptive error when the update fails', async () => {
    chain.result.error = { message: 'db down' };
    await expect(sweepVoiceCallZombies(env)).rejects.toThrow(
      'Voice-call zombie sweep failed: db down'
    );
  });
});
