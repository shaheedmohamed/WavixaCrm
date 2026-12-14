/**
 * CRM Service
 * API client and session management for Wavixa WhatsApp CRM
 */

import axios from 'axios';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

class CrmService {
  constructor() {
    this.tokenKey = 'crm_auth_token';
    this.userKey = 'crm_auth_user';
  }

  getToken() {
    return localStorage.getItem(this.tokenKey);
  }

  getUser() {
    const raw = localStorage.getItem(this.userKey);
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  setUser(user) {
    if (user) {
      localStorage.setItem(this.userKey, JSON.stringify(user));
    } else {
      localStorage.removeItem(this.userKey);
    }
  }

  setToken(token) {
    if (token) {
      localStorage.setItem(this.tokenKey, token);
    } else {
      localStorage.removeItem(this.tokenKey);
    }
  }

  isAuthenticated() {
    return Boolean(this.getToken() && this.getUser());
  }

  isOwner() {
    const user = this.getUser();
    return user && user.crm_role === 'owner';
  }

  isAgent() {
    const user = this.getUser();
    return user && user.crm_role === 'agent';
  }

  isAdmin() {
    const user = this.getUser();
    return user && user.crm_role === 'admin';
  }

  logout() {
    this.setToken(null);
    this.setUser(null);
  }

  client() {
    const token = this.getToken();
    const c = axios.create({
      baseURL: `${API_BASE}/crm`,
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    // A revoked/expired token produces raw "Unauthenticated." alerts on every
    // screen — clear it and bounce to CRM login instead of dead-ending.
    c.interceptors.response.use(
      (r) => r,
      (err) => {
        if (err?.response?.status === 401 && !location.pathname.startsWith('/crm/login')) {
          this.logout();
          location.href = '/crm/login';
        }
        return Promise.reject(err);
      }
    );
    return c;
  }

  async login(email, password) {
    const resp = await axios.post(`${API_BASE}/crm/auth/login`, { email, password });
    if (resp.data?.success && resp.data?.token) {
      this.setToken(resp.data.token);
      this.setUser(resp.data.user);
    }
    return resp.data;
  }

  async me() {
    const resp = await this.client().get('/me');
    if (resp.data?.user) {
      this.setUser(resp.data.user);
    }
    return resp.data;
  }

  async getStats() {
    const resp = await this.client().get('/stats');
    return resp.data;
  }

  // Devices
  async getDevices() {
    const resp = await this.client().get('/devices');
    return resp.data;
  }

  async initDevice(payload = {}) {
    const resp = await this.client().post('/devices/init', payload);
    return resp.data;
  }

  async getDeviceStatus(id) {
    const resp = await this.client().get(`/devices/${id}/status`);
    return resp.data;
  }

  async reconnectDevice(id) {
    const resp = await this.client().post(`/devices/${id}/reconnect`);
    return resp.data;
  }

  async updateDevice(id, data) {
    const resp = await this.client().put(`/devices/${id}`, data);
    return resp.data;
  }

  async disconnectDevice(id) {
    const resp = await this.client().post(`/devices/${id}/disconnect`);
    return resp.data;
  }

  async syncDeviceHistory(id) {
    const resp = await this.client().post(`/devices/${id}/sync-history`);
    return resp.data;
  }

  async getSyncStatus() {
    const resp = await this.client().get('/sync-status');
    return resp.data;
  }

  // Address book
  async getContacts(params = {}) {
    const resp = await this.client().get('/contacts', { params });
    return resp.data;
  }

  async addContact(data) {
    const resp = await this.client().post('/contacts', data);
    return resp.data;
  }

  async updateContact(id, data) {
    const resp = await this.client().put(`/contacts/${id}`, data);
    return resp.data;
  }

  async deleteContact(id) {
    const resp = await this.client().delete(`/contacts/${id}`);
    return resp.data;
  }

  async importContacts(formData) {
    const resp = await this.client().post('/contacts/import', formData);
    return resp.data;
  }

  async deleteDevice(id) {
    const resp = await this.client().delete(`/devices/${id}`);
    return resp.data;
  }

  // Agents
  async getAgents() {
    const resp = await this.client().get('/agents');
    return resp.data;
  }

  async createAgent(data) {
    const resp = await this.client().post('/agents', data);
    return resp.data;
  }

  async updateAgent(id, data) {
    const resp = await this.client().put(`/agents/${id}`, data);
    return resp.data;
  }

  async deleteAgent(id) {
    const resp = await this.client().delete(`/agents/${id}`);
    return resp.data;
  }

  // Open conversations a single agent is currently holding.
  async getAgentConversations(id) {
    const resp = await this.client().get(`/agents/${id}/conversations`);
    return resp.data;
  }

  // Drop the agent's lock on every open chat so they return to the shared queue.
  async releaseAgentConversations(id) {
    const resp = await this.client().post(`/agents/${id}/release-conversations`);
    return resp.data;
  }

  // Groups — shared device scope per team
  async getGroups() {
    const resp = await this.client().get('/groups');
    return resp.data;
  }

  async createGroup(data) {
    const resp = await this.client().post('/groups', data);
    return resp.data;
  }

  async updateGroup(id, data) {
    const resp = await this.client().put(`/groups/${id}`, data);
    return resp.data;
  }

  async deleteGroup(id) {
    const resp = await this.client().delete(`/groups/${id}`);
    return resp.data;
  }

  // Conversations & Messages
  async getConversations(params = {}) {
    const resp = await this.client().get('/conversations', { params });
    return resp.data;
  }

  async startConversation(data) {
    const resp = await this.client().post('/conversations/new', data);
    return resp.data;
  }

  // Real WhatsApp group creation — engine sends the w:g2 <create> stanza.
  async createWhatsAppGroup(data) {
    const resp = await this.client().post('/conversations/new-group', data);
    return resp.data;
  }

  // Real group edits — subject, picture, settings toggles on the live group.
  async updateWhatsAppGroup(conversationId, data) {
    const resp = await this.client().post(`/conversations/${conversationId}/group-update`, data);
    return resp.data;
  }

  async getMessages(conversationId, params = {}) {
    const resp = await this.client().get(`/conversations/${conversationId}/messages`, { params });
    return resp.data;
  }

  async sendMessage(data) {
    const resp = await this.client().post('/messages/send', data, { timeout: 80000 });
    return resp.data;
  }

  async retryMessage(messageId) {
    const resp = await this.client().post(`/messages/${messageId}/retry`, {}, { timeout: 80000 });
    return resp.data;
  }

  async getChatLists() {
    const resp = await this.client().get('/chat-lists');
    return resp.data;
  }
  async saveChatList(data) {
    const resp = await this.client().post('/chat-lists', data);
    return resp.data;
  }
  async deleteChatList(id) {
    const resp = await this.client().delete('/chat-lists/' + id);
    return resp.data;
  }
  async getQuickReplies() {
    const resp = await this.client().get('/quick-replies');
    return resp.data;
  }
  async saveQuickReply(data) {
    const resp = await this.client().post('/quick-replies', data);
    return resp.data;
  }
  async deleteQuickReply(id) {
    const resp = await this.client().delete('/quick-replies/' + id);
    return resp.data;
  }
  async pinConversation(conversationId, pinned) {
    const resp = await this.client().post('/conversations/' + conversationId + '/pin-chat', { pinned });
    return resp.data;
  }
  async pinMessage(messageId, duration) {
    const resp = await this.client().post('/messages/' + messageId + '/pin', { duration });
    return resp.data;
  }
  async unpinMessage(conversationId) {
    const resp = await this.client().post('/conversations/' + conversationId + '/unpin');
    return resp.data;
  }
  async toggleStar(messageId) {
    const resp = await this.client().post('/messages/' + messageId + '/star');
    return resp.data;
  }
  async getStarred(conversationId) {
    const resp = await this.client().get('/conversations/' + conversationId + '/starred');
    return resp.data;
  }
  async removeChatListMembers(id, conversationIds) {
    const resp = await this.client().post('/chat-lists/' + id + '/remove-members', { conversation_ids: conversationIds });
    return resp.data;
  }

  // Snooze — park the chat until the timer expires, then it resurfaces alone.
  async snoozeConversation(id, payload = {}) {
    const resp = await this.client().post('/conversations/' + id + '/snooze', payload);
    return resp.data;
  }
  async unsnoozeConversation(id) {
    const resp = await this.client().post('/conversations/' + id + '/unsnooze');
    return resp.data;
  }

  // Internal team notes attached to a conversation (shift handover).
  async getNotes(conversationId) {
    const resp = await this.client().get('/conversations/' + conversationId + '/notes');
    return resp.data;
  }
  async addNote(conversationId, body) {
    const resp = await this.client().post('/conversations/' + conversationId + '/notes', { body });
    return resp.data;
  }
  async deleteNote(noteId) {
    const resp = await this.client().delete('/notes/' + noteId);
    return resp.data;
  }

  async sendMedia(formData) {
    const resp = await this.client().post('/messages/send-media', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
      timeout: 180000,
    });
    return resp.data;
  }

  async sendTyping(conversationId, state = 'composing') {
    const resp = await this.client().post('/messages/typing', {
      conversation_id: conversationId,
      state,
    });
    return resp.data;
  }

  async sendReaction(data) {
    const resp = await this.client().post('/messages/reaction', data);
    return resp.data;
  }

  async forwardMessage(data) {
    const resp = await this.client().post('/messages/forward', data);
    return resp.data;
  }

  async deleteMessage(data) {
    const resp = await this.client().post('/messages/delete', data);
    return resp.data;
  }

  async getGroupMembers(conversationId) {
    const resp = await this.client().get(`/conversations/${conversationId}/members`);
    return resp.data;
  }

  async resolveConversation(id, rating = null, note = null) {
    const resp = await this.client().post(`/conversations/${id}/resolve`, { rating, note });
    return resp.data;
  }

  async assignConversation(id, agentId = null) {
    const resp = await this.client().post(`/conversations/${id}/assign`, { agent_id: agentId });
    return resp.data;
  }

  async claimConversation(id) {
    const resp = await this.client().post(`/conversations/${id}/claim`);
    return resp.data;
  }

  async transferConversation(id, agentId) {
    const resp = await this.client().post(`/conversations/${id}/transfer`, { agent_id: agentId });
    return resp.data;
  }

  async reopenConversation(id) {
    const resp = await this.client().post(`/conversations/${id}/reopen`);
    return resp.data;
  }

  async renameConversation(id, name) {
    const resp = await this.client().put(`/conversations/${id}`, { name });
    return resp.data;
  }

  async getConversationMedia(id, params = {}) {
    const resp = await this.client().get(`/conversations/${id}/media`, { params });
    return resp.data;
  }

  // CRM Pricing & Plans
  async getPricingPlans() {
    const token = this.getToken();
    const resp = await axios.get(`${API_BASE}/crm/plans`, {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    return resp.data;
  }

  async calculateQuote(payload) {
    const resp = await axios.post(`${API_BASE}/crm/plans/calculate`, payload);
    return resp.data;
  }

  async subscribePlan(planSlug, paymentMethod = 'demo_checkout') {
    const resp = await this.client().post('/plans/subscribe', {
      plan_slug: planSlug,
      payment_method: paymentMethod,
    });
    return resp.data;
  }

  async purchaseAddon(addonType, quantity = 1, messageTier = 'tier_1k') {
    const resp = await this.client().post('/plans/addons/purchase', {
      addon_type: addonType,
      quantity,
      message_tier: messageTier,
    });
    return resp.data;
  }

  // ---- API keys ----------------------------------------------------------
  // Platform-level /api-keys endpoints — same sanctum token as the CRM,
  // just a different URL prefix than /crm.
  rootClient() {
    const token = this.getToken();
    return axios.create({
      baseURL: API_BASE,
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  }

  async getApiKeys(params = {}) {
    const resp = await this.rootClient().get('/api-keys', { params });
    return resp.data;
  }

  async createApiKey(data) {
    const resp = await this.rootClient().post('/api-keys', data);
    return resp.data;
  }

  async updateApiKey(id, data) {
    const resp = await this.rootClient().put(`/api-keys/${id}`, data);
    return resp.data;
  }

  async regenerateApiKey(id) {
    const resp = await this.rootClient().post(`/api-keys/${id}/regenerate`);
    return resp.data;
  }

  async deleteApiKey(id) {
    const resp = await this.rootClient().delete(`/api-keys/${id}`);
    return resp.data;
  }

  async getApiKeyLogs(id, params = {}) {
    const resp = await this.rootClient().get(`/api-keys/${id}/logs`, { params });
    return resp.data;
  }

  // Fire a real request against the public API from the docs test console —
  // goes through the VerifyApiKey middleware like any external client.
  async publicApiRequest(path, apiKey, payload = {}, method = 'post') {
    const resp = await axios({
      method,
      url: `${API_BASE}/public/${String(path).replace(/^\//, '')}`,
      data: method === 'get' ? undefined : payload,
      params: method === 'get' ? payload : undefined,
      headers: { Accept: 'application/json', 'X-API-Key': apiKey },
      validateStatus: () => true,
    });
    return { status: resp.status, data: resp.data };
  }
}

export default new CrmService();
