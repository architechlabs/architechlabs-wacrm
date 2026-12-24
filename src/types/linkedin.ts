export type LinkedInConfigStatus =
  | 'selecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface LinkedInAvailablePage {
  urn: string;
  id: string;
  name: string | null;
  vanityName: string | null;
  logoUrl: string | null;
}

export interface LinkedInConfigPublic {
  id: string;
  account_id: string;
  connected_by_user_id: string | null;
  member_urn: string | null;
  member_name: string | null;
  member_email: string | null;
  organization_urn: string | null;
  organization_id: string | null;
  page_name: string | null;
  vanity_name: string | null;
  logo_url: string | null;
  scopes: string[];
  available_pages: LinkedInAvailablePage[];
  status: LinkedInConfigStatus;
  token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  last_synced_at: string | null;
  last_analytics_synced_at: string | null;
  last_error: string | null;
  connected_at: string | null;
  created_at: string;
  updated_at: string;
}

export type LinkedInPostContentType =
  | 'text'
  | 'image'
  | 'video'
  | 'document'
  | 'article'
  | 'multi_image'
  | 'poll'
  | 'unknown';

export type LinkedInPostSource = 'linkedin' | 'crm';

export interface LinkedInPost {
  id: string;
  account_id: string;
  linkedin_config_id: string;
  post_urn: string;
  author_urn: string | null;
  commentary: string | null;
  content_type: LinkedInPostContentType;
  visibility: string | null;
  permalink: string | null;
  media_urn: string | null;
  media_url: string | null;
  lifecycle_state: string | null;
  source: LinkedInPostSource;
  created_by_user_id: string | null;
  published_at: string | null;
  comment_count: number;
  last_comment_at: string | null;
  last_comment_preview: string | null;
  unread_count: number;
  assigned_to_user_id: string | null;
  assigned_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LinkedInComment {
  id: string;
  account_id: string;
  linkedin_config_id: string;
  post_id: string;
  comment_urn: string;
  parent_comment_urn: string | null;
  actor_urn: string | null;
  actor_name: string | null;
  text: string | null;
  commented_at: string;
  is_own: boolean;
  read_at: string | null;
  created_at: string;
}

export interface LinkedInPostNote {
  id: string;
  account_id: string;
  post_id: string;
  author_user_id: string | null;
  body: string;
  created_at: string;
}

export interface LinkedInQuickReply {
  id: string;
  title: string;
  content_text: string;
}

export interface LinkedInMember {
  id: string;
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
}

export interface LinkedInAnalyticsDaily {
  id: string;
  account_id: string;
  linkedin_config_id: string;
  metric_date: string;
  followers_total: number | null;
  follower_gain: number;
  page_views: number;
  unique_page_views: number;
  impressions: number;
  unique_impressions: number;
  clicks: number;
  likes: number;
  comments: number;
  shares: number;
  engagement: number;
  synced_at: string;
  created_at: string;
  updated_at: string;
}

export interface LinkedInPostMetric {
  id: string;
  account_id: string;
  linkedin_config_id: string;
  post_id: string;
  impressions: number;
  unique_impressions: number;
  clicks: number;
  likes: number;
  comments: number;
  shares: number;
  engagement: number;
  synced_at: string;
  created_at: string;
  updated_at: string;
  post?: Pick<
    LinkedInPost,
    | 'id'
    | 'post_urn'
    | 'commentary'
    | 'permalink'
    | 'published_at'
    | 'content_type'
    | 'source'
  > | null;
}

export interface LinkedInAnalyticsResponse {
  daily: LinkedInAnalyticsDaily[];
  posts: LinkedInPostMetric[];
  last_analytics_synced_at: string | null;
}
