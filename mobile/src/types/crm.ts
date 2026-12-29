export type CrmRole = 'owner' | 'admin' | 'agent';

export interface User {
  id: number;
  name: string;
  email: string;
  avatar?: string | null;
  crm_role: CrmRole;
  crm_parent_id?: number | null;
  assigned_sessions?: number[];
  group_id?: number | null;
  group_name?: string | null;
  active_chats?: number | null;
  max_active_chats?: number | null;
}

export interface SessionDevice {
  id: number;
  device_name?: string | null;
  phone_number?: string | null;
  status?: string | null;
}

export interface Conversation {
  id: number;
  session_id: number;
  contact_jid: string;
  contact_phone?: string | null;
  contact_name?: string | null;
  contact_username?: string | null;
  contact_avatar?: string | null;
  is_group?: boolean;
  is_pinned?: boolean;
  // When the pin was placed — the pinned block orders by this (frozen), so
  // new messages never move a pinned row out of its slot.
  pinned_at?: string | null;
  created_at?: string | null;
  pinned_message_id?: number | null;
  pin_expires_at?: string | null;
  archived_at?: string | null;
  unread_count: number;
  last_message?: string | null;
  last_message_at?: string | null;
  last_message_type?: string | null;
  last_message_direction?: 'incoming' | 'outgoing' | null;
  last_message_status?:
    | 'pending'
    | 'queued'
    | 'processing'
    | 'retrying'
    | 'ambiguous'
    | 'sent'
    | 'delivered'
    | 'read'
    | 'failed'
    | null;
  assigned_agent_id?: number | null;
  assigned_at?: string | null;
  resolved_at?: string | null;
  resolved_by?: number | null;
  transferred_by?: number | null;
  last_outgoing_user_id?: number | null;
  rating?: number | null;
  rating_note?: string | null;
  session?: SessionDevice | null;
  assigned_agent?: { id: number; name: string } | null;
  transferred_by_user?: { id: number; name: string } | null;
  transferred_by_agent?: { id: number; name: string } | null;
  resolved_by_agent?: { id: number; name: string } | null;
  last_outgoing_user?: { id: number; name: string } | null;
  // Live "يكتب الآن…" flag — `by` carries the typer's name in groups.
  typing?: { by?: string | null } | null;
  // Peer presence pushed by the engine — drives the "متصل الآن" badge.
  presence?: 'available' | 'unavailable' | null;
  last_seen_at?: string | null;
  // Snoozed chats hide from normal tabs until this timestamp passes.
  snoozed_until?: string | null;
  snoozed_by?: number | null;
  // Team-wide in-app clear watermark. Old messages stay in the database but
  // are never returned to the client; later traffic starts a fresh thread.
  cleared_at?: string | null;
  cleared_before?: string | null;
  cleared_by?: number | null;
  // Server-side mute mirror (1/0 from a subquery) — syncs the mute across
  // devices; local chatPrefs still covers the same-device fast path.
  is_muted?: number | null;
  // Server-side "mark as unread" flag (1/0 subquery like is_muted) — makes
  // the manual mark show up in the unread filter and on other devices.
  marked_unread?: number | null;
  // Per-user «تميّز بصورة» — storage path of the picked image that replaces
  // this contact's avatar for me only (served through /crm/avatar/{id}).
  custom_avatar?: string | null;
}

export interface ConversationNote {
  id: number;
  body: string;
  created_at?: string | null;
  author?: { id: number; name: string } | null;
}

export interface PinnedPreview {
  id: number;
  message_id: string;
  direction: 'incoming' | 'outgoing';
  message_type: string;
  message: string;
  sender_name?: string | null;
  expires_at?: string | null;
}

export interface MediaMeta {
  mediaKey?: string;
  directPath?: string;
  url?: string;
  mimetype?: string;
  fileName?: string;
  type?: string;
  seconds?: number;
}

export interface MessageReaction {
  emoji: string;
  from?: string;
  timestamp?: number;
}

// A resolved @mention — backend decorateMentions() maps the raw JID onto
// the contact-book/pushname name and the PN digits.
export interface MentionRef {
  jid: string;
  phone?: string | null;
  name?: string | null;
}

export interface Message {
  id: number;
  message_id: string;
  conversation_id: number;
  direction: 'incoming' | 'outgoing';
  from?: string | null;
  to?: string | null;
  sender_name?: string | null;
  sender_phone?: string | null;
  message?: string | null;
  message_type: string;
  media_url?: string | null;
  media_mime_type?: string | null;
  media_caption?: string | null;
  media_size?: number | null;
  media_meta?: MediaMeta | null;
  reactions?: MessageReaction[] | null;
  mentioned_jids?: string[] | null;
  mentions?: MentionRef[] | null;
  is_forwarded?: boolean;
  timestamp: string;
  status?:
    | 'pending'
    | 'queued'
    | 'processing'
    | 'retrying'
    | 'ambiguous'
    | 'sent'
    | 'delivered'
    | 'read'
    | 'failed'
    | null;
  origin?: string | null;
  idempotency_key?: string | null;
  error_message?: string | null;
  sent_at?: string | null;
  delivered_at?: string | null;
  read_at?: string | null;
  created_at?: string | null;
  reply_to_id?: string | null;
  starred_at?: string | null;
  starred_by_user_id?: number | null;
  starred_by?: { id: number; name: string } | null;
  sent_by_user_id?: number | null;
  sent_by?: { id: number; name: string } | null;
  revoked_at?: string | null;
  edited_at?: string | null;
  is_view_once?: boolean | null;
  internal_note?: string | null;
  internal_note_by?: string | null;
  payload?: {
    client_ref?: string | null;
    poll?: { name: string; options: string[]; selectableCount: number } | null;
    event?: {
      name: string;
      description?: string;
      startTime?: number;
      endTime?: number;
      isCanceled?: boolean;
      locationName?: string;
    } | null;
    invite?: {
      groupName?: string;
      caption?: string;
      inviteCode?: string;
      inviteExpiration?: number;
    } | null;
    /** Reply-to-a-status (incoming replies + phone echoes) — status card. */
    status_quote?: StatusQuoteRef | null;
    /** CRM-sent status reply (replyStatus endpoint) — same card. */
    status_reply?: StatusQuoteRef | null;
  } | null;
  local_uri?: string | null;
  upload_progress?: number | null;
  client_temp_id?: string | null;
  edit_spec?: MediaEditSpec | null;
  retry_payload?: {
    kind: 'text' | 'media';
    text?: string;
    replyToId?: string | null;
    mentions?: string[];
    file?: { uri: string; name?: string; mimeType?: string; size?: number };
    mediaType?: 'image' | 'video' | 'audio' | 'voice' | 'document';
    caption?: string;
    editSpec?: MediaEditSpec | null;
  } | null;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DrawStroke {
  color: string;
  widthRatio: number;
  points: [number, number][];
}

export interface TextOverlayItem {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
  bgStyle: 'none' | 'dark' | 'solid';
  fontSizeRatio: number;
}

export interface EmojiStickerItem {
  id: string;
  emoji: string;
  /** Normalized center position (0..1) inside the displayed image. */
  x: number;
  y: number;
  /** Sticker size relative to min(image width, height). */
  sizeRatio: number;
  /** Radians — same sign as RN rotateZ (clockwise positive). */
  angle?: number;
}

export interface MediaEditSpec {
  rotation?: number;
  crop?: CropRect;
  strokes?: DrawStroke[];
  texts?: TextOverlayItem[];
  emojis?: EmojiStickerItem[];
  trimStart?: number;
  trimEnd?: number;
  duration?: number;
  muteAudio?: boolean;
  /** WhatsApp HD toggle — default send keeps original bytes; hd:false
   *  downscales to standard quality (img ≤1600px / video 720p). */
  hd?: boolean;
}

export interface ChatList {
  id: number;
  name: string;
  color?: string | null;
  conversation_ids: number[];
}

export interface StarredMessageItem {
  id: number;
  message_id?: string | null;
  conversation_id: number;
  message?: string | null;
  message_type: string;
  media_caption?: string | null;
  // Media fields — the backend now ships them so the list can render real
  // thumbnails instead of a bare "صورة :" label.
  media_url?: string | null;
  media_mime_type?: string | null;
  media_size?: number | null;
  media_meta?: MediaMeta | null;
  local_uri?: string | null;
  direction: 'incoming' | 'outgoing';
  sender_name?: string | null;
  timestamp?: string | null;
  starred_at?: string | null;
  starred_by?: { id: number; name: string } | null;
  conversation?: Conversation | null;
}

// Global media library — a Message plus the conversation it belongs to.
// `sent_by` carries the teammate who sent an outgoing row; null there means
// it went out from the WhatsApp app itself. Incoming rows attribute through
// sender_name / the conversation contact.
export interface StickerItem {
  id: number;
  media_url: string;
  width?: number | null;
  height?: number | null;
  is_animated?: boolean;
  favorite?: boolean;
  last_used_at?: string | null;
}

export type MediaLibraryKind = 'media' | 'docs' | 'links';

export interface MediaLibraryItem extends Message {
  conversation?: Conversation | null;
}

export interface QuickReply {
  id: number;
  shortcut: string;
  message: string;
  is_shared?: boolean;
  owner_id?: number;
  owner_name?: string | null;
  mine?: boolean;
}

export interface Agent {
  id: number;
  name: string;
  email: string;
  crm_role: CrmRole;
  status?: string;
  active_chats?: number;
}

export type FilterScope =
  | 'chats'
  | 'groups'
  | 'mine'
  | 'unassigned'
  | 'unread'
  | 'favorites'
  | 'waiting'
  | 'snoozed'
  | 'resolved'
  | 'archived'
  | 'all'
  | `list:${number}`;

// One row in the global scheduled-messages center — carries the chat it
// belongs to so the app can label + deep-link without extra fetches.
export interface ScheduledMessageItem {
  id: number;
  body: string;
  send_at: string;
  status: string;
  by?: string | null;
  conversation?: Conversation | null;
}

export interface GroupMember {
  jid: string;
  phone?: string | null;
  lid?: string | null;
  name?: string | null;
  admin?: boolean;
  superadmin?: boolean;
}

export interface GroupPastMember {
  jid: string;
  phone?: string | null;
  lid?: string | null;
  name?: string | null;
  leave_reason?: number;
  leave_ts?: number;
}

export interface GroupMembersResponse {
  success: boolean;
  subject?: string;
  owner?: string | null;
  created_at?: number | null;
  announce?: boolean | null;
  restrict?: boolean | null;
  members: GroupMember[];
  past: GroupPastMember[];
}

// WhatsApp Status / story — one ring segment in the viewer.
export interface StatusItem {
  id: number;
  poster_phone?: string | null;
  poster_name?: string | null;
  poster_avatar?: string | null;
  is_mine: boolean;
  type: 'text' | 'image' | 'video' | 'audio' | 'voice' | string;
  body?: string | null;
  media_url?: string | null;
  media_mime_type?: string | null;
  has_lazy_media?: boolean;
  posted_at?: string | null;
  expires_at?: string | null;
  deleted_at?: string | null;
  viewed_at?: string | null;
  // Our own emoji on someone else's story (❤️ like or a reaction).
  my_reaction?: string | null;
  // منشن/خلفية النص لحالاتنا النصية — stored in audience/meta on post.
  background_color?: string | null;
  font?: number | null;
  // @-mention jids this story carries (max 5 by WhatsApp). mentioned_me
  // is computed server-side against our own session phone → «أُشرت فيها».
  mentions?: string[] | null;
  mentioned_me?: boolean;
  // Synthetic «حالتي» row for an outbox job still uploading — the viewer
  // plays it like a posted story with a live progress overlay (WhatsApp's
  // "sending" item). job_id resolves live state via statusOutbox.get().
  pending?: boolean;
  job_id?: string;
}

// Status reference embedded on a chat message that replied to a story —
// drives the "الحالة" quote card + tap-to-open deep link.
export interface StatusQuoteRef {
  status_id?: number | null;
  is_mine?: boolean;
  type?: string | null;
  body?: string | null;
  media_url?: string | null;
  poster_name?: string | null;
  deleted_at?: string | null;
}

// One contact's ring — ordered newest-first like the backend returns.
// Archived groups ship with items: [] and lazy-load on open; `thumb` always
// carries the newest story's preview so the ring face isn't avatar-only.
export interface StatusGroup {
  poster_phone: string;
  poster_name?: string | null;
  poster_avatar?: string | null;
  count: number;
  unseen_count?: number;
  has_deleted?: boolean;
  latest_at?: string | null;
  thumb?: {
    id?: number;
    type?: string | null;
    body?: string | null;
    media_url?: string | null;
    media_mime_type?: string | null;
    has_lazy_media?: boolean;
  } | null;
  items: StatusItem[];
  has_more?: boolean;
}

export interface StatusesResponse {
  success: boolean;
  mine: StatusItem[];
  mine_has_more?: boolean;
  recent: StatusGroup[];
  viewed: StatusGroup[];
  muted: StatusGroup[];
  // Posting session's audience setting — the composer preselects it.
  my_privacy?: StatusPrivacy | null;
}

// WhatsApp's "خصوصية الحالة" — contacts / contacts-except / share-with-only.
export interface StatusPrivacy {
  mode: 'contacts' | 'except' | 'only';
  list: string[];
}

// One row of the "شوهدت من N" sheet for our own stories.
export interface StatusViewerRow {
  viewer_phone: string;
  name: string;
  /** 1:1 chat with this viewer when one exists — the sheet's reply icon. */
  conversation_id?: number | null;
  avatar?: string | null;
  viewed_at?: string | null;
  liked_at?: string | null;
  reaction?: string | null;
}

export interface StatusItemsResponse {
  success: boolean;
  items: StatusItem[];
}

// ── «البياع» — Trendat sales bot ────────────────────────────────────────

export interface SellerBotSessionDevice {
  id: number;
  phone_number?: string | null;
  device_name?: string | null;
  status?: string | null;
}

export interface SellerBotSettings {
  id: number;
  session_id: number;
  is_enabled: boolean;
  ai_model?: string | null;
  persona?: string | null;
  store_base_url?: string | null;
  store_api_key_set?: boolean;
  store_slug?: string | null;
  store_products_path?: string | null;
  store_order_path?: string | null;
  store_quote_path?: string | null;
  store_auth_mode?: 'bearer' | 'header' | 'query';
  currency?: string | null;
  required_fields?: string[];
  context_limit?: number;
}

export type SellerBotKnowledgeKind = 'fact' | 'faq' | 'policy' | 'tactic' | 'product';

export interface SellerBotKnowledgeItem {
  id: number;
  kind: SellerBotKnowledgeKind;
  title: string;
  content: string;
  is_enabled: boolean;
  source: 'manual' | 'coach';
  updated_at?: string;
}

export interface SellerBotCoachMessage {
  id: number;
  role: 'owner' | 'bot';
  content: string;
  learned?: { id: number; title: string }[] | null;
  created_at?: string;
}

export interface SellerBotOrderItem {
  product_id?: number | string | null;
  name: string;
  qty: number;
  price?: number | null;
}

export type SellerBotOrderStatus =
  | 'pending_confirmation'
  | 'confirmed'
  | 'submitted'
  | 'submit_failed'
  | 'cancelled';

export interface SellerBotOrder {
  id: number;
  customer_jid: string;
  customer_phone?: string | null;
  customer_name?: string | null;
  address?: string | null;
  notes?: string | null;
  items?: SellerBotOrderItem[] | null;
  total?: string | number | null;
  currency?: string | null;
  status: SellerBotOrderStatus;
  store_order_id?: string | null;
  cancel_reason?: string | null;
  confirmed_at?: string | null;
  created_at?: string;
}
