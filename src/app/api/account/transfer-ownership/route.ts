import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';

export async function POST() {
  try {
    await getCurrentAccount();
    return NextResponse.json(
      {
        error:
          'Organization ownership transfer is retired. Platform Owner appoints Org Admins.',
      },
      { status: 410 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
