import { describe, it, expect } from 'vitest';
import {
  extractCommentEvents,
  isOwnComment,
} from './comments-webhook';

describe('extractCommentEvents', () => {
  it('parses the entry.changes[] delivery shape', () => {
    const events = extractCommentEvents([
      {
        id: '17841400000000000',
        time: 1716300000,
        changes: [
          {
            field: 'comments',
            value: {
              id: '17900000000000000',
              parent_id: '17890000000000000',
              text: 'Nice post!',
              from: { id: '17841400000000001', username: 'commenter' },
              media: { id: '17850000000000000', media_product_type: 'REELS' },
            },
          },
        ],
      },
    ]);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      igUserId: '17841400000000000',
      commentId: '17900000000000000',
      parentCommentId: '17890000000000000',
      text: 'Nice post!',
      fromIgsid: '17841400000000001',
      fromUsername: 'commenter',
      mediaId: '17850000000000000',
      mediaProductType: 'REELS',
      isSelfComment: false,
    });
    // Unix seconds → ms conversion
    expect(events[0].notifiedAtMs).toBe(1716300000 * 1000);
  });

  it('parses the flat entry.field/entry.value delivery shape', () => {
    const events = extractCommentEvents([
      {
        id: '17841400000000000',
        time: 1716300000,
        field: 'comments',
        value: {
          id: '17900000000000001',
          text: 'Flat shape comment',
          from: { username: 'commenter-no-id' },
          media: { id: '17850000000000000', media_product_type: 'FEED' },
        },
      },
    ]);

    expect(events).toHaveLength(1);
    expect(events[0].commentId).toBe('17900000000000001');
    expect(events[0].fromIgsid).toBeNull();
    expect(events[0].fromUsername).toBe('commenter-no-id');
    expect(events[0].parentCommentId).toBeNull();
  });

  it('accepts comment_id as an alias of id', () => {
    const events = extractCommentEvents([
      {
        id: 'ig-1',
        changes: [
          {
            field: 'comments',
            value: {
              comment_id: 'cmt-99',
              media: { id: 'm-1' },
            },
          },
        ],
      },
    ]);
    expect(events).toHaveLength(1);
    expect(events[0].commentId).toBe('cmt-99');
  });

  it('ignores non-comments fields and incomplete values', () => {
    const events = extractCommentEvents([
      {
        id: 'ig-1',
        changes: [
          { field: 'live_comments', value: { id: 'x', media: { id: 'm' } } },
          { field: 'mentions', value: { id: 'y', media: { id: 'm' } } },
          { field: 'comments', value: { text: 'no id', media: { id: 'm' } } },
          { field: 'comments', value: { id: 'z' } }, // no media id
        ],
      },
    ]);
    expect(events).toHaveLength(0);
  });

  it('detects self comments via self_ig_scoped_id or matching from.id', () => {
    const events = extractCommentEvents([
      {
        id: 'ig-self',
        changes: [
          {
            field: 'comments',
            value: {
              id: 'c1',
              media: { id: 'm-1' },
              from: { id: 'someone-else', self_ig_scoped_id: 'ig-self' },
            },
          },
          {
            field: 'comments',
            value: {
              id: 'c2',
              media: { id: 'm-1' },
              from: { id: 'ig-self', username: 'me' },
            },
          },
          {
            field: 'comments',
            value: {
              id: 'c3',
              media: { id: 'm-1' },
              from: { id: 'outsider', username: 'them' },
            },
          },
        ],
      },
    ]);

    expect(events).toHaveLength(3);
    expect(events[0].isSelfComment).toBe(true);
    expect(events[1].isSelfComment).toBe(true);
    expect(events[2].isSelfComment).toBe(false);
  });

  it('handles entries without comments gracefully', () => {
    expect(extractCommentEvents([])).toHaveLength(0);
    expect(
      extractCommentEvents([{ id: 'ig-1', time: 1 }])
    ).toHaveLength(0);
  });
});

describe('isOwnComment', () => {
  it('flags self-reported comments as own', () => {
    expect(
      isOwnComment(
        { isSelfComment: true, fromUsername: 'whatever' },
        'myhandle'
      )
    ).toBe(true);
  });

  it('falls back to username comparison case-insensitively', () => {
    expect(
      isOwnComment({ isSelfComment: false, fromUsername: 'MyHandle' }, 'myhandle')
    ).toBe(true);
    expect(
      isOwnComment({ isSelfComment: false, fromUsername: 'someone' }, 'myhandle')
    ).toBe(false);
  });

  it('returns false when identity is unknown', () => {
    expect(isOwnComment({ isSelfComment: false, fromUsername: null }, 'h')).toBe(
      false
    );
    expect(isOwnComment({ isSelfComment: false, fromUsername: 'x' }, null)).toBe(
      false
    );
  });
});
