import { apiClient } from './api';
import {
  Conversation,
  Message,
  PinnedPreview,
  Agent,
  QuickReply,
  SessionDevice,
  ChatList,
  MediaEditSpec,
  StarredMessageItem,
  GroupMembersResponse,
  StatusesResponse,
  StatusItemsResponse,
  StatusViewerRow,
  ConversationNote,
  MediaLibraryItem,
  MediaLibraryKind,
  StickerItem,
} from '../types/crm';

export interface ConversationsParams {
  scope?: string;
  unread_only?: boolean;
  groups_only?: boolean;
  include_groups?: boolean;
  archived?: boolean;
  session_id?: number;
  search?: string;
  per_page?: number;
  page?: number;
}

export interface MessagesResponse {
  success: boolean;
  conversation: Conversation;
  messages: Message[];
  cleared_conversation_ids?: number[];
  pinned?: PinnedPreview | null;
  // Live "يكتب الآن…" flag — `by` carries the typer's name in groups.
  typing?: { by?: string | null } | null;
  has_more?: boolean;
  has_newer?: boolean;
}

export const chatService = {
  async getConversations(params: ConversationsParams = {}) {
    const queryParams: Record<string, any> = {};

    if (params.scope && params.scope !== 'all') {
      queryParams.scope = params.scope;
    }
    if (params.unread_only) {
      queryParams.unread_only = 1;
    }
    if (params.groups_only) {
      queryParams.groups_only = 1;
    }
    if (params.include_groups) {
      queryParams.include_groups = 1;
    }
    if (params.archived) {
      queryParams.archived = 1;
    }
    if (params.session_id) {
      queryParams.session_id = params.session_id;
    }
    if (params.search && params.search.trim()) {
      queryParams.search = params.search.trim();
    }
    if (params.per_page) {
      queryParams.per_page = params.per_page;
    }
    if (params.page) {
      queryParams.page = params.page;
    }

    const response = await apiClient.get<{
      success: boolean;
      conversations: Conversation[];
      cleared_conversation_ids?: number[];
      pagination: { current_page: number; last_page: number; total: number };
    }>('/crm/conversations', { params: queryParams });

    return response.data;
  },

  async permanentlyDeleteConversations(conversationIds: number[]) {
    const response = await apiClient.post<{
      success: boolean;
      conversation_ids: number[];
      conversation_count: number;
      message?: string;
    }>('/crm/conversations/delete-permanent', {
      conversation_ids: conversationIds,
    });
    return response.data;
  },

  async getStats() {
    const response = await apiClient.get<{
      success: boolean;
      stats: {
        total_devices: number;
        connected_devices: number;
        total_agents: number;
        total_conversations: number;
        unread_conversations: number;
        resolved_conversations: number;
        messages_sent_today: number;
        messages_received_today: number;
      };
    }>('/crm/stats');
    return response.data;
  },

  async getMessages(
    conversationId: number,
    options: { before_id?: number; after_id?: number; around_id?: number | string; limit?: number; peek?: boolean } = {}
  ) {
    const response = await apiClient.get<MessagesResponse>(`/crm/conversations/${conversationId}/messages`, {
      params: options,
    });
    return response.data;
  },

  async sendMessage(
    conversationId: number,
    message: string,
    replyToId?: string | null,
    sessionId?: number,
    mentions?: string[] | null,
    clientRef?: string,
  ) {
    const payload: Record<string, any> = {
      conversation_id: conversationId,
      message,
    };
    if (replyToId) payload.reply_to_id = replyToId;
    if (sessionId) payload.session_id = sessionId;
    if (mentions?.length) payload.mentions = mentions;
    if (clientRef) payload.client_ref = clientRef;

    const response = await apiClient.post('/crm/messages/send', payload, {
      timeout: 80000,
    });
    return response.data;
  },

  async retryMessage(messageId: number) {
    const response = await apiClient.post(`/crm/messages/${messageId}/retry`, {}, {
      timeout: 80000,
    });
    return response.data;
  },

  // WhatsApp "edit message" — protocolMessage{MESSAGE_EDIT} swaps the text
  // in place on every device; the backend enforces the 15-minute window.
  async editMessage(conversationId: number, messageId: string | number, message: string) {
    const response = await apiClient.post('/crm/messages/edit', {
      conversation_id: conversationId,
      message_id: messageId,
      message,
    });
    return response.data;
  },

  // Relayed to the WhatsApp engine as a chatstate stanza — the customer
  // sees "typing…" while the agent composes, same as WhatsApp Web.
  // Backend throttles to one stanza per ~4s per chat.
  sendTyping(conversationId: number, state: 'composing' | 'paused' = 'composing') {
    void apiClient
      .post('/crm/messages/typing', { conversation_id: conversationId, state })
      .catch(() => undefined);
  },

  async sendMedia(
    conversationId: number,
    file: { uri: string; name?: string; mimeType?: string },
    type: 'image' | 'video' | 'audio' | 'voice' | 'document',
    options: {
      caption?: string;
      sessionId?: number;
      replyToId?: string | null;
      editSpec?: MediaEditSpec | null;
      clientRef?: string;
      onUploadProgress?: (percent: number) => void;
    } = {}
  ) {
    const formData = new FormData();
    formData.append('conversation_id', String(conversationId));
    formData.append('type', type);
    if (options.caption) formData.append('caption', options.caption);
    if (options.sessionId) formData.append('session_id', String(options.sessionId));
    if (options.replyToId) formData.append('reply_to_id', options.replyToId);
    if (options.editSpec) formData.append('edit_spec', JSON.stringify(options.editSpec));
    if (options.clientRef) formData.append('client_ref', options.clientRef);

    const filename = file.name || file.uri.split('/').pop() || (type === 'image' ? 'photo.jpg' : type === 'video' ? 'video.mp4' : 'upload.bin');
    let mime = file.mimeType;
    if (!mime || mime === 'application/octet-stream') {
      const ext = filename.split('.').pop()?.toLowerCase();
      if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';
      else if (ext === 'png') mime = 'image/png';
      else if (ext === 'webp') mime = 'image/webp';
      else if (ext === 'mp4') mime = 'video/mp4';
      else if (ext === 'mov') mime = 'video/quicktime';
      else if (ext === 'm4a') mime = 'audio/m4a';
      else if (ext === 'ogg' || ext === 'opus') mime = 'audio/ogg';
      else if (ext === 'mp3') mime = 'audio/mpeg';
      else if (ext === 'pdf') mime = 'application/pdf';
      else if (type === 'image') mime = 'image/jpeg';
      else if (type === 'video') mime = 'video/mp4';
      else if (type === 'audio' || type === 'voice') mime = 'audio/m4a';
      else mime = 'application/octet-stream';
    }

    // @ts-ignore React Native file object
    formData.append('file', {
      uri: file.uri,
      name: filename,
      type: mime,
    });

    const response = await apiClient.post('/crm/messages/send-media', formData, {
      headers: {
        // Same keep-alive poison guard as status uploads: a retried multipart
        // body must never reuse the socket a previous upload died half-way on.
        'Content-Type': 'multipart/form-data',
        Connection: 'close',
      },
      // Large videos can legitimately need minutes on mobile uplinks; the
      // durable outbox makes a long upload safe, while a short client timeout
      // only creates ambiguous retries without making the network faster.
      timeout: 600000,
      onUploadProgress: (progressEvent) => {
        if (!options.onUploadProgress) return;
        const total = progressEvent.total || 0;
        if (total > 0) {
          const pct = Math.min(99, Math.max(1, Math.round((progressEvent.loaded * 100) / total)));
          options.onUploadProgress(pct);
        }
      },
    });
    options.onUploadProgress?.(100);
    return response.data;
  },

  async getConversationMedia(conversationId: number, limit: number = 60, kind: 'media' | 'links' = 'media') {
    const response = await apiClient.get<{ success: boolean; media: Message[] }>(
      `/crm/conversations/${conversationId}/media`,
      { params: { limit, kind } }
    );
    return response.data;
  },

  // In-conversation search — the global messages search scoped to this chat.
  async searchConversation(
    conversationId: number,
    q: string
  ): Promise<{ success: boolean; messages: { id: number; message_id: string | null; timestamp?: string }[] }> {
    const response = await apiClient.get('/crm/search/messages', {
      params: { q, conversation_id: conversationId },
    });
    return response.data;
  },

  // Group member → 1:1 chat (reply privately). Server resolves PN/LID.
  async openMemberConversation(conversationId: number, sender: string) {
    const response = await apiClient.post('/crm/conversations/open-member', {
      conversation_id: conversationId,
      sender,
    });
    return response.data;
  },

  // Team-only note pinned under a single bubble — null clears it.
  async setMessageNote(messageId: number, note: string) {
    const response = await apiClient.put(`/crm/messages/${messageId}/note`, { note });
    return response.data;
  },

  async scheduleMessage(conversationId: number, body: string, sendAt: string) {
    const response = await apiClient.post('/crm/messages/schedule', {
      conversation_id: conversationId,
      body,
      send_at: sendAt,
    });
    return response.data;
  },

  async listScheduledMessages(conversationId: number) {
    const response = await apiClient.get(`/crm/conversations/${conversationId}/scheduled`);
    return response.data;
  },

  async cancelScheduledMessage(id: number) {
    const response = await apiClient.delete(`/crm/scheduled/${id}`);
    return response.data;
  },

  // Global center — every pending scheduled row across all visible chats.
  async listAllScheduledMessages() {
    const response = await apiClient.get('/crm/scheduled');
    return response.data;
  },

  async rescheduleScheduledMessage(id: number, sendAt: string) {
    const response = await apiClient.post(`/crm/scheduled/${id}/reschedule`, {
      send_at: sendAt,
    });
    return response.data;
  },

  async translate(text: string, target: string = 'ar') {
    const response = await apiClient.get('/crm/translate', {
      params: { text, target },
    });
    return response.data;
  },

  async getGroupMembers(conversationId: number): Promise<GroupMembersResponse> {
    const response = await apiClient.get<GroupMembersResponse>(
      `/crm/conversations/${conversationId}/members`
    );
    return response.data;
  },

  async renameConversation(conversationId: number, contactName: string) {
    const response = await apiClient.put(`/crm/conversations/${conversationId}`, {
      name: contactName,
    });
    return response.data;
  },

  async getChatLists(): Promise<{ success: boolean; lists: ChatList[] }> {
    const response = await apiClient.get('/crm/chat-lists');
    return response.data;
  },

  async saveChatList(payload: {
    id?: number;
    name: string;
    color?: string | null;
    conversation_ids?: number[];
  }): Promise<{ success: boolean; list: ChatList }> {
    const response = await apiClient.post('/crm/chat-lists', payload);
    return response.data;
  },

  async deleteChatList(id: number): Promise<{ success: boolean }> {
    const response = await apiClient.delete(`/crm/chat-lists/${id}`);
    return response.data;
  },

  async removeChatListMembers(id: number, conversationIds: number[]): Promise<{ success: boolean }> {
    const response = await apiClient.post(`/crm/chat-lists/${id}/remove-members`, {
      conversation_ids: conversationIds,
    });
    return response.data;
  },

  // Snooze — park the chat until the timer expires, then it resurfaces alone.
  async snoozeConversation(conversationId: number, payload: { minutes?: number; until?: string } = {}) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/snooze`, payload);
    return response.data;
  },

  async unsnoozeConversation(conversationId: number) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/unsnooze`);
    return response.data;
  },

  // Internal team notes — shift handover, visible to the whole team.
  async getNotes(conversationId: number): Promise<{ success: boolean; notes: ConversationNote[] }> {
    const response = await apiClient.get(`/crm/conversations/${conversationId}/notes`);
    return response.data;
  },

  async addNote(conversationId: number, body: string): Promise<{ success: boolean; note: ConversationNote }> {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/notes`, { body });
    return response.data;
  },

  async deleteNote(noteId: number): Promise<{ success: boolean }> {
    const response = await apiClient.delete(`/crm/notes/${noteId}`);
    return response.data;
  },

  async archiveConversation(conversationId: number, archived: boolean = true) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/archive`, {
      archived,
    });
    return response.data;
  },

  async pinConversation(conversationId: number, pinned: boolean = true) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/pin-chat`, {
      pinned,
    });
    return response.data;
  },

  // Per-user «تميّز بصورة» — picked image replaces the contact's avatar for
  // me only; the backend normalizes it to a square jpeg and serves it
  // through the regular avatar endpoint, so it renders exactly like a real
  // profile picture everywhere.
  async setConversationAvatar(
    conversationId: number,
    file: { uri: string; name?: string; mimeType?: string }
  ) {
    const formData = new FormData();
    const filename = file.name || file.uri.split('/').pop() || 'avatar.jpg';
    let mime = file.mimeType;
    if (!mime || mime === 'application/octet-stream') {
      const ext = filename.split('.').pop()?.toLowerCase();
      mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    }
    // @ts-ignore React Native file object
    formData.append('avatar', { uri: file.uri, name: filename, type: mime });
    const response = await apiClient.post(
      `/crm/conversations/${conversationId}/custom-avatar`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 }
    );
    return response.data as { success: boolean; custom_avatar?: string };
  },

  async removeConversationAvatar(conversationId: number) {
    const response = await apiClient.delete(`/crm/conversations/${conversationId}/custom-avatar`);
    return response.data;
  },

  // Bulk «تميّز بصورة» — one upload applies the same image to every
  // selected chat; the backend normalizes once and shares the file.
  async setConversationsAvatar(
    conversationIds: number[],
    file: { uri: string; name?: string; mimeType?: string }
  ) {
    const formData = new FormData();
    for (const id of conversationIds) formData.append('conversation_ids[]', String(id));
    const filename = file.name || file.uri.split('/').pop() || 'avatar.jpg';
    let mime = file.mimeType;
    if (!mime || mime === 'application/octet-stream') {
      const ext = filename.split('.').pop()?.toLowerCase();
      mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    }
    // @ts-ignore React Native file object
    formData.append('avatar', { uri: file.uri, name: filename, type: mime });
    const response = await apiClient.post('/crm/conversations/custom-avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000,
    });
    return response.data as { success: boolean; custom_avatar?: string };
  },

  async removeConversationsAvatar(conversationIds: number[]) {
    const response = await apiClient.post('/crm/conversations/custom-avatar/remove', {
      conversation_ids: conversationIds,
    });
    return response.data;
  },

  async muteConversation(conversationId: number, muted: boolean, until: string | null = null) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/mute`, {
      muted,
      until,
    });
    return response.data;
  },

  /** Bulk mute upload — local-only mutes (pre-server-mute builds, offline
   *  toggles) never reached the backend, so pushes kept ringing. Union
   *  semantics server-side: upserts only, never deletes. */
  async syncMutes(mutes: { conversation_id: number; muted_until: string | null }[]) {
    const response = await apiClient.post('/crm/conversations/mutes/sync', { mutes });
    return response.data;
  },

  /** Per-user "mark as unread" — persisted server-side (the unread filter
   *  is a server query; a local-only flag never showed up in it). */
  async markConversationUnread(conversationId: number, unread: boolean) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/mark-unread`, { unread });
    return response.data;
  },

  /** Bulk upload of local unread marks — same union semantics as syncMutes. */
  async syncUnreadMarks(conversationIds: number[]) {
    const response = await apiClient.post('/crm/conversations/unread-marks/sync', {
      conversation_ids: conversationIds,
    });
    return response.data;
  },

  async forwardMessage(messageId: string | number, targetConversationIds: number[], clientRef?: string) {
    const response = await apiClient.post('/crm/messages/forward', {
      message_id: messageId,
      target_conversation_ids: targetConversationIds,
      ...(clientRef ? { client_ref: clientRef } : {}),
    });
    return response.data;
  },

  async sendReaction(conversationId: number, messageId: string | number, emoji: string | null) {
    const response = await apiClient.post('/crm/messages/reaction', {
      conversation_id: conversationId,
      message_id: messageId,
      emoji: emoji || '',
    });
    return response.data;
  },

  async claimConversation(conversationId: number) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/claim`);
    return response.data;
  },

  async resolveConversation(conversationId: number, rating?: number, ratingNote?: string) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/resolve`, {
      rating,
      rating_note: ratingNote,
    });
    return response.data;
  },

  async reopenConversation(conversationId: number) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/reopen`);
    return response.data;
  },

  async transferConversation(conversationId: number, targetAgentId: number, note?: string) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/transfer`, {
      agent_id: targetAgentId,
      note,
    });
    return response.data;
  },

  async pinMessage(messageId: number, duration: number = 604800) {
    const response = await apiClient.post(`/crm/messages/${messageId}/pin`, { duration });
    return response.data;
  },

  async unpinMessage(conversationId: number) {
    const response = await apiClient.post(`/crm/conversations/${conversationId}/unpin`);
    return response.data;
  },

  async toggleStar(messageId: number) {
    const response = await apiClient.post(`/crm/messages/${messageId}/star`);
    return response.data;
  },

  async getStarredMessages() {
    const response = await apiClient.get('/crm/starred-messages');
    return response.data;
  },

  // Global media library — WhatsApp's Media/Docs/Links split across every
  // visible chat. `before_id` pages backwards; each row carries its
  // conversation + sender attribution (sent_by employee, or null = WhatsApp).
  async getMediaLibrary(
    kind: MediaLibraryKind,
    opts: { before_id?: number; limit?: number } = {}
  ): Promise<{ success: boolean; items: MediaLibraryItem[]; has_more: boolean }> {
    const response = await apiClient.get<{
      success: boolean;
      items: MediaLibraryItem[];
      has_more: boolean;
    }>('/crm/media-library', {
      params: { kind, before_id: opts.before_id, limit: opts.limit },
    });
    return response.data;
  },

  async getStatuses() {
    const response = await apiClient.get<StatusesResponse>('/crm/statuses');
    return response.data;
  },

  // ---- sticker library (picker + favorites) ----

  async getStickers(): Promise<{ success: boolean; stickers: StickerItem[]; syncing?: boolean }> {
    const response = await apiClient.get('/crm/stickers');
    return response.data;
  },

  async favoriteSticker(messageId: number) {
    const response = await apiClient.post('/crm/stickers/from-message', { message_id: messageId });
    return response.data;
  },

  async deleteSticker(id: number) {
    const response = await apiClient.delete(`/crm/stickers/${id}`);
    return response.data;
  },

  // Stickers resend the SERVER-side file — the library entry already lives in
  // crm_media, so no upload round-trip: the backend resolves media_url to a
  // local path and hands the engine a localFilePath.
  async sendSticker(
    conversationId: number,
    sticker: StickerItem,
    options: { clientRef?: string; replyToId?: string | null; sessionId?: number } = {}
  ) {
    const response = await apiClient.post('/crm/messages/send-media', {
      conversation_id: conversationId,
      type: 'sticker',
      media_url: sticker.media_url,
      client_ref: options.clientRef,
      reply_to_id: options.replyToId ?? undefined,
      session_id: options.sessionId,
    });
    return response.data;
  },

  // Full story list for one poster — archived/truncated rings lazy-load
  // through here; pass { mine: true } for the owner's own stories or
  // { status_id } to fetch a single row (status-reply quote deep link).
  async getStatusItems(opts: { poster_phone?: string; mine?: boolean; status_id?: number }) {
    const response = await apiClient.get<StatusItemsResponse>('/crm/statuses/items', {
      params: opts,
    });
    return response.data;
  },

  async viewStatus(id: number | string) {
    const response = await apiClient.post(`/crm/statuses/${id}/view`);
    return response.data;
  },

  // Post a status — text goes as JSON, media/voice as multipart like
  // sendMedia. `privacy` = {mode:'contacts'|'except'|'only', list:[phone]}.
  async postStatus(opts: {
    type: 'text' | 'image' | 'video' | 'voice';
    text?: string;
    backgroundColor?: string;
    font?: number;
    caption?: string;
    sessionId?: number;
    privacy?: { mode: string; list: string[] };
    file?: { uri: string; name?: string; mimeType?: string };
    editSpec?: MediaEditSpec | null;
    /** Status music sticker — audio track muxed server-side (image→video,
     *  video→replaced audio). Only meaningful with file present. */
    music?: { uri: string; name?: string; mimeType?: string };
    /** @-mentioned contact phones (digits) — engine unions them into the
     *  audience + sends each a statusMentionMessage. Max 5 server-side. */
    mentions?: string[];
    /** Idempotency key — the outbox job id. The backend returns the
     *  already-created row on a retried post instead of duplicating the
     *  story when an earlier attempt timed out after reaching the engine. */
    postRef?: string;
    /** Multi-segment video statuses share one server-side master upload. */
    sourceUploadToken?: string;
    sourcePreserve?: boolean;
    sourceFinal?: boolean;
    /** true on follower segments: send the token WITHOUT the file bytes. */
    useSharedSource?: boolean;
    onUploadProgress?: (percent: number) => void;
  }) {
    if (opts.type === 'text') {
      const response = await apiClient.post('/crm/statuses', {
        type: 'text',
        text: opts.text ?? '',
        background_color: opts.backgroundColor,
        font: opts.font,
        session_id: opts.sessionId,
        privacy: opts.privacy,
        mentions: opts.mentions?.length ? opts.mentions : undefined,
        post_ref: opts.postRef,
      }, { timeout: 120000 });
      return response.data;
    }

    const formData = new FormData();
    formData.append('type', opts.type);
    if (opts.caption) formData.append('caption', opts.caption);
    if (opts.sessionId) formData.append('session_id', String(opts.sessionId));
    if (opts.editSpec) formData.append('edit_spec', JSON.stringify(opts.editSpec));
    // PHP parses privacy[mode]/privacy[list][] into the array the validator
    // expects — a raw JSON string would fail 'privacy' => 'array'.
    if (opts.privacy) {
      formData.append('privacy[mode]', opts.privacy.mode);
      for (const p of opts.privacy.list) formData.append('privacy[list][]', p);
    }
    for (const m of opts.mentions ?? []) formData.append('mentions[]', m);
    if (opts.postRef) formData.append('post_ref', opts.postRef);
    if (opts.sourceUploadToken) formData.append('source_upload_token', opts.sourceUploadToken);
    if (opts.sourcePreserve) formData.append('source_preserve', '1');
    if (opts.sourceFinal) formData.append('source_final', '1');
    if (opts.music?.uri) {
      // @ts-ignore React Native file object
      formData.append('music', {
        uri: opts.music.uri,
        name: opts.music.name || opts.music.uri.split('/').pop() || 'music.mp3',
        type: opts.music.mimeType || 'audio/mpeg',
      });
    }
    if (opts.file && !opts.useSharedSource) {
      const filename = opts.file.name || opts.file.uri.split('/').pop() || 'status.bin';
      // @ts-ignore React Native file object
      formData.append('file', {
        uri: opts.file.uri,
        name: filename,
        type: opts.file.mimeType || 'application/octet-stream',
      });
    }
    const response = await apiClient.post('/crm/statuses', formData, {
      // 'Connection: close' — a retried upload must not reuse the keep-alive
      // socket a previous attempt died on (nginx 408 mid-upload leaves the
      // stream desynced; the next request on it 400s instantly).
      headers: { 'Content-Type': 'multipart/form-data', Connection: 'close' },
      // Big video uploads on mobile data can legitimately take minutes —
      // a tight timeout was the top cause of «الحالة بتفشل». The outbox
      // queue + progress make a long wait survivable.
      timeout: 600000,
      onUploadProgress: (progressEvent) => {
        if (!opts.onUploadProgress) return;
        const total = progressEvent.total ?? 0;
        if (total > 0) {
          opts.onUploadProgress(Math.round((progressEvent.loaded / total) * 100));
        }
      },
    });
    return response.data;
  },

  async deleteStatus(id: number | string) {
    const response = await apiClient.delete(`/crm/statuses/${id}`);
    return response.data;
  },

  async getStatusViewers(id: number | string) {
    const response = await apiClient.get<{ success: boolean; count: number; viewers: StatusViewerRow[] }>(
      `/crm/statuses/${id}/viewers`
    );
    return response.data;
  },

  async replyStatus(id: number | string, text: string) {
    const response = await apiClient.post(`/crm/statuses/${id}/reply`, { text }, { timeout: 120000 });
    return response.data;
  },

  // Empty emoji removes our reaction.
  async reactStatus(id: number | string, emoji: string) {
    const response = await apiClient.post(`/crm/statuses/${id}/react`, { emoji }, { timeout: 60000 });
    return response.data;
  },

  async muteStatus(posterPhone: string) {
    const response = await apiClient.post('/crm/statuses/mute', { poster_phone: posterPhone });
    return response.data;
  },

  async unmuteStatus(posterPhone: string) {
    const response = await apiClient.post('/crm/statuses/unmute', { poster_phone: posterPhone });
    return response.data;
  },

  async saveStatusPrivacy(sessionId: number, privacy: { mode: string; list: string[] }) {
    const response = await apiClient.post('/crm/statuses/privacy', {
      session_id: sessionId,
      ...privacy,
    });
    return response.data;
  },

  async forwardStatus(id: number | string, conversationId: number) {
    const response = await apiClient.post(`/crm/statuses/${id}/forward`, {
      conversation_id: conversationId,
    });
    return response.data;
  },

  async searchMessages(q: string) {
    const response = await apiClient.get<{ success: boolean; messages: StarredMessageItem[] }>(
      '/crm/search/messages',
      { params: { q } }
    );
    return response.data;
  },

  async deleteMessage(messageId: string | number, conversationId: number, forEveryone: boolean = false) {
    const response = await apiClient.post('/crm/messages/delete', {
      message_id: messageId,
      conversation_id: conversationId,
      for_everyone: forEveryone,
    });
    return response.data;
  },

  async getAgents(): Promise<{ success: boolean; agents: Agent[] }> {
    const response = await apiClient.get('/crm/agents');
    return response.data;
  },

  async getQuickReplies(): Promise<{ success: boolean; quick_replies: QuickReply[] }> {
    const response = await apiClient.get('/crm/quick-replies');
    const raw = response.data?.replies || response.data?.quick_replies || [];
    const normalized: QuickReply[] = raw.map((r: any) => ({
      id: r.id,
      shortcut: r.shortcut || '',
      message: r.body || r.message || '',
      is_shared: Boolean(r.is_shared),
      owner_id: r.owner_id,
      owner_name: r.owner_name ?? null,
      mine: r.mine !== undefined ? Boolean(r.mine) : true,
    }));
    return {
      success: Boolean(response.data?.success),
      quick_replies: normalized,
    };
  },

  async saveQuickReply(payload: {
    id?: number;
    shortcut: string;
    body: string;
    is_shared: boolean;
  }): Promise<{ success: boolean }> {
    const response = await apiClient.post('/crm/quick-replies', payload);
    return { success: Boolean(response.data?.success) };
  },

  async deleteQuickReply(id: number): Promise<{ success: boolean }> {
    const response = await apiClient.delete(`/crm/quick-replies/${id}`);
    return { success: Boolean(response.data?.success) };
  },

  async getDevices(): Promise<{ success: boolean; devices: SessionDevice[] }> {
    const response = await apiClient.get('/crm/devices');
    return response.data;
  },

  async startConversation(phoneNumber: string, sessionId?: number, message?: string) {
    const response = await apiClient.post('/crm/conversations/new', {
      phone: phoneNumber,
      session_id: sessionId,
      message,
    });
    return response.data;
  },
};
