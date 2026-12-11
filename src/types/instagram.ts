export type InstagramConfigStatus = 'connected' | 'disconnected' | 'error';

export type InstagramConversationStatus = 'open' | 'closed';

export type InstagramMessageDirection = 'inbound' | 'outbound';

export type InstagramMessageContentType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'file'
  | 'unsupported';

export type InstagramMessageStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface InstagramConfigPublic {
  id: string;
  account_id: string;
  ig_user_id: string;
  username: string | null;
  name: string | null;
  profile_picture_url: string | null;
  token_expires_at: string | null;
  status: InstagramConfigStatus;
  connected_at: string | null;
  subscribed_at: string | null;
}

export interface InstagramContact {
  id: string;
  account_id: string;
  igsid: string;
  username: string | null;
  name: string | null;
  profile_picture_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface InstagramConversation {
  id: string;
  account_id: string;
  instagram_config_id: string;
  contact_id: string;
  status: InstagramConversationStatus;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_inbound_at: string | null;
  unread_count: number;
  assigned_to: string | null;
  created_at: string;
  updated_at: string;
  contact?: InstagramContact | null;
}

export interface InstagramMessage {
  id: string;
  account_id: string;
  conversation_id: string;
  ig_message_id: string | null;
  direction: InstagramMessageDirection;
  content_type: InstagramMessageContentType;
  content_text: string | null;
  media_url: string | null;
  media_mime_type: string | null;
  status: InstagramMessageStatus;
  error_message: string | null;
  sent_by_user_id: string | null;
  created_at: string;
}

export interface InstagramMediaThread {
  id: string;
  account_id: string;
  instagram_config_id: string;
  ig_media_id: string;
  media_product_type: string | null;
  caption: string | null;
  media_url: string | null;
  thumbnail_url: string | null;
  permalink: string | null;
  media_timestamp: string | null;
  last_comment_at: string | null;
  last_comment_preview: string | null;
  unread_count: number;
  created_at: string;
  updated_at: string;
}

export interface InstagramComment {
  id: string;
  account_id: string;
  instagram_config_id: string;
  media_id: string;
  ig_comment_id: string;
  parent_ig_comment_id: string | null;
  from_igsid: string | null;
  from_username: string | null;
  text: string | null;
  commented_at: string;
  is_own: boolean;
  read_at: string | null;
  created_at: string;
}
