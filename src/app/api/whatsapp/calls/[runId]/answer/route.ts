import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json(
    { error: 'Inbound call answering moved to the persistent /ws/agent-listen WebSocket.' },
    { status: 410 },
  );
}
