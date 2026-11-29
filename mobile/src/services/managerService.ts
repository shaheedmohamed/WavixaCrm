import { apiClient } from './api';
import { Conversation } from '../types/crm';

// ---- Team / agents ----------------------------------------------------------

export interface ManagerAgent {
  id: number;
  name: string;
  email: string;
  group_id?: number | null;
  group_name?: string | null;
  status?: string;
  active_chats?: number;
  max_active_chats?: number | null;
  is_full?: boolean;
  assigned_sessions?: number[];
}

export interface AgentPerfMember {
  id: number;
  name: string;
  messages_sent: number;
  conversations_open: number;
  awaiting_reply: number;
  avg_response_seconds: number | null;
  avg_rating: number | null;
  avg_handle_seconds: number | null;
  transfers_in: number;
  transfers_out: number;
  last_activity_at: string | null;
  max_active_chats?: number | null;
}

export interface AgentPerformance {
  members: AgentPerfMember[];
  totals: {
    messages_sent: number;
    conversations_open: number;
    awaiting_reply: number;
    resolved: number;
    avg_response_seconds: number | null;
  };
}

export interface AgentConversationRow {
  id: number;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_jid?: string | null;
  last_message?: string | null;
  last_message_at?: string | null;
  unread_count?: number;
  is_group?: boolean;
}

export interface CrmGroup {
  id: number;
  name: string;
  session_ids?: number[];
  members_count?: number;
}

export interface AgentPayload {
  name: string;
  email: string;
  password?: string;
  assigned_sessions?: number[];
  group_id?: number | null;
  status?: string;
  max_active_chats?: number | null;
}

// ---- Devices ----------------------------------------------------------------

export interface ManagerDevice {
  id: number;
  session_token?: string;
  device_name?: string | null;
  phone_number?: string | null;
  status: string;
  connected_at?: string | null;
  last_activity_at?: string | null;
}

// ---- Auto-reply -------------------------------------------------------------

export interface AutoReplySettings {
  auto_reply: {
    is_enabled: boolean;
    mode?: string;
    trigger_modes?: string[];
    work_hours?: { start?: string; end?: string; all_day?: boolean } | null;
    reply_message?: string | null;
    ai_prompt?: string | null;
    ai_enabled?: boolean;
    session_id?: number | null;
    [key: string]: unknown;
  };
  sessions: { id: number; device_name?: string | null; phone_number?: string | null }[];
}

export interface AutoReplyLog {
  id: number;
  session_id?: number;
  from?: string;
  incoming?: string;
  reply?: string;
  mode?: string;
  created_at?: string;
}

// ---- Alerts -----------------------------------------------------------------

export interface AlertPrefs {
  enabled: boolean;
  alert_wait: boolean;
  wait_minutes: number;
  alert_device_down: boolean;
  alert_agent_cap: boolean;
  keywords: string[];
  daily_report_at: string | null;
}

export interface ManagerAlert {
  id: number;
  type: string;
  conversation_id?: number | null;
  session_id?: number | null;
  title: string;
  body: string;
  meta?: Record<string, unknown> | null;
  read_at?: string | null;
  created_at: string;
}

// ---- Audit / report ---------------------------------------------------------

export interface AuditLogRow {
  id: number;
  actor_id?: number;
  actor_name?: string;
  action: string;
  conversation_id?: number | null;
  session_id?: number | null;
  message_id?: number | null;
  meta?: Record<string, unknown> | null;
  ip?: string;
  created_at: string;
}

export interface DailyReport {
  date: string;
  sent: number;
  received: number;
  resolved: number;
  open: number;
  peak_hour: number | null;
  avg_handle_seconds: number | null;
  ranking: { id: number; name: string; messages_sent: number; resolved: number }[];
}

// ---- Platform admin ---------------------------------------------------------

export interface AdminOverview {
  customers: number;
  agents: number;
  conversations: number;
  open_conversations?: number;
  devices?: number;
  connected_devices?: number;
  messages_today?: number;
}

export interface AdminCustomer {
  id: number;
  name: string;
  email: string;
  status?: string;
  created_at?: string;
  conversations_count?: number;
  devices_count?: number;
  agents_count?: number;
  last_seen_at?: string | null;
}

export interface AdminDevice extends ManagerDevice {
  user_name?: string;
  user_email?: string;
}

export interface AdminLoginRow {
  id: number;
  user_id?: number;
  user_name?: string;
  email?: string;
  ip?: string;
  device?: string;
  success?: boolean;
  created_at: string;
}

// ---- Origins / contacts -----------------------------------------------------

export interface MessageOriginsTotals {
  incoming_messages: number;
  with_country: number;
  shared_pins: number;
  business_profiles: number;
  located_contacts: number;
}

export interface LocatedContact {
  id: number;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_country?: string | null;
  business_address?: string | null;
  business_latitude?: number | null;
  business_longitude?: number | null;
  business_profile_checked_at?: string | null;
  last_message_at?: string | null;
}

export interface SharedPin {
  id: number;
  conversation_id?: number;
  from?: string | null;
  latitude: number;
  longitude: number;
  message?: string | null;
  created_at?: string;
}

export interface MessageOrigins {
  totals: MessageOriginsTotals;
  by_country: { sender_country: string | null; messages: number; last_message_at?: string | null }[];
  located: LocatedContact[];
  pins: SharedPin[];
}

export interface CrmContact {
  id: number;
  name: string;
  phone: string;
  email?: string | null;
  notes?: string | null;
  created_at?: string;
}

interface Pagination {
  current_page: number;
  last_page: number;
  total: number;
}

const data = <T>(res: { data?: T }): T => res.data as T;

// ---- Team --------------------------------------------------------------------

export async function getAgents(): Promise<ManagerAgent[]> {
  const res = await apiClient.get<{ agents: ManagerAgent[] }>('/crm/agents');
  return data(res).agents ?? [];
}

export async function getAgentPerformance(period: 'today' | '7d' | '30d' | 'all' = 'today'): Promise<AgentPerformance> {
  const res = await apiClient.get<AgentPerformance & { success: boolean }>('/crm/agent-performance', { params: { period } });
  const d = data(res);
  return { members: d.members ?? [], totals: d.totals };
}

export async function createAgent(payload: AgentPayload) {
  const res = await apiClient.post('/crm/agents', payload);
  return data<{ success: boolean; agent: ManagerAgent; message?: string }>(res);
}

export async function updateAgent(id: number, payload: AgentPayload) {
  const res = await apiClient.put(`/crm/agents/${id}`, payload);
  return data<{ success: boolean; agent: ManagerAgent; message?: string }>(res);
}

export async function deleteAgent(id: number) {
  const res = await apiClient.delete(`/crm/agents/${id}`);
  return data<{ success: boolean; message?: string }>(res);
}

export async function getAgentConversations(id: number): Promise<AgentConversationRow[]> {
  const res = await apiClient.get<{ conversations: AgentConversationRow[] }>(`/crm/agents/${id}/conversations`);
  return data(res).conversations ?? [];
}

export async function releaseAgentConversations(id: number) {
  const res = await apiClient.post(`/crm/agents/${id}/release-conversations`);
  return data<{ success: boolean; released?: number; message?: string }>(res);
}

export async function transferConversation(conversationId: number, agentId: number) {
  const res = await apiClient.post(`/crm/conversations/${conversationId}/transfer`, { agent_id: agentId });
  return data<{ success: boolean; message?: string }>(res);
}

/** Owner-side assign — agent_id null parks the chat back in the pool. */
export async function assignConversation(conversationId: number, agentId: number | null) {
  const res = await apiClient.post(`/crm/conversations/${conversationId}/assign`, { agent_id: agentId });
  return data<{ success: boolean; message?: string }>(res);
}

/** SLA view — every open chat whose last word is the customer's. */
export async function getWaitingConversations(): Promise<Conversation[]> {
  const res = await apiClient.get<{ conversations: Conversation[] }>('/crm/conversations', {
    params: { scope: 'waiting', per_page: 100, include_groups: true },
  });
  return data(res).conversations ?? [];
}

// ---- Groups ------------------------------------------------------------------

export async function getGroups(): Promise<CrmGroup[]> {
  const res = await apiClient.get<{ groups: CrmGroup[] }>('/crm/groups');
  return data(res).groups ?? [];
}

export async function createGroup(payload: { name: string; session_ids?: number[] }) {
  const res = await apiClient.post('/crm/groups', payload);
  return data<{ success: boolean; group: CrmGroup; message?: string }>(res);
}

export async function updateGroup(id: number, payload: { name?: string; session_ids?: number[] }) {
  const res = await apiClient.put(`/crm/groups/${id}`, payload);
  return data<{ success: boolean; group: CrmGroup; message?: string }>(res);
}

export async function deleteGroup(id: number) {
  const res = await apiClient.delete(`/crm/groups/${id}`);
  return data<{ success: boolean; message?: string }>(res);
}

// ---- Devices -----------------------------------------------------------------

export async function getDevices(): Promise<ManagerDevice[]> {
  const res = await apiClient.get<{ devices: ManagerDevice[] }>('/crm/devices');
  return data(res).devices ?? [];
}

export async function reconnectDevice(id: number) {
  const res = await apiClient.post(`/crm/devices/${id}/reconnect`);
  return data<{ success: boolean; message?: string }>(res);
}

export async function updateDevice(id: number, payload: { device_name?: string }) {
  const res = await apiClient.put(`/crm/devices/${id}`, payload);
  return data<{ success: boolean; device?: ManagerDevice; message?: string }>(res);
}

export async function disconnectDevice(id: number) {
  const res = await apiClient.post(`/crm/devices/${id}/disconnect`);
  return data<{ success: boolean; message?: string }>(res);
}

export async function syncDeviceHistory(id: number) {
  const res = await apiClient.post(`/crm/devices/${id}/sync-history`);
  return data<{ success: boolean; message?: string }>(res);
}

export async function deleteDevice(id: number) {
  const res = await apiClient.delete(`/crm/devices/${id}`);
  return data<{ success: boolean; message?: string }>(res);
}

// ---- Auto-reply --------------------------------------------------------------

export async function getAutoReplySettings(): Promise<AutoReplySettings> {
  const res = await apiClient.get<AutoReplySettings>('/crm/auto-reply');
  return data(res);
}

export async function saveAutoReplySettings(payload: Record<string, unknown>) {
  const res = await apiClient.post('/crm/auto-reply', payload);
  return data<{ success: boolean; auto_reply?: AutoReplySettings['auto_reply']; message?: string }>(res);
}

export async function getAutoReplyLogs(page = 1): Promise<{ logs: AutoReplyLog[]; pagination: Pagination }> {
  const res = await apiClient.get<{ logs: AutoReplyLog[]; pagination: Pagination }>('/crm/auto-reply/logs', { params: { page } });
  const d = data(res);
  return { logs: d.logs ?? [], pagination: d.pagination };
}

export async function testAutoReplyAI(testMessage: string, sessionId: number) {
  const res = await apiClient.post('/crm/auto-reply/test-ai', { test_message: testMessage, session_id: sessionId });
  return data<{ success: boolean; reply?: string; message?: string }>(res);
}

// ---- Alerts ------------------------------------------------------------------

export async function getAlertPrefs(): Promise<AlertPrefs> {
  const res = await apiClient.get<{ prefs: AlertPrefs }>('/crm/alert-prefs');
  return data(res).prefs;
}

export async function updateAlertPrefs(payload: Partial<AlertPrefs>): Promise<AlertPrefs> {
  const res = await apiClient.put<{ prefs: AlertPrefs }>('/crm/alert-prefs', payload);
  return data(res).prefs;
}

export async function listAlerts(page = 1): Promise<{ alerts: ManagerAlert[]; unread: number; pagination: Pagination }> {
  const res = await apiClient.get<{ alerts: ManagerAlert[]; unread: number; pagination: Pagination }>('/crm/alerts', { params: { page } });
  const d = data(res);
  return { alerts: d.alerts ?? [], unread: d.unread ?? 0, pagination: d.pagination };
}

export async function markAlertsRead(id?: number) {
  const res = await apiClient.post('/crm/alerts/read', id ? { id } : {});
  return data<{ success: boolean }>(res);
}

// ---- Audit / report ----------------------------------------------------------

export async function getAuditLogs(params: { action?: string; q?: string; page?: number } = {}): Promise<{ logs: AuditLogRow[]; actions: string[]; pagination: Pagination }> {
  const res = await apiClient.get<{ logs: AuditLogRow[]; actions: string[]; pagination: Pagination }>('/crm/audit-logs', { params });
  const d = data(res);
  return { logs: d.logs ?? [], actions: d.actions ?? [], pagination: d.pagination };
}

export async function getDailyReport(date?: string): Promise<DailyReport> {
  const res = await apiClient.get<{ report: DailyReport }>('/crm/daily-report', { params: date ? { date } : {} });
  return data(res).report;
}

// ---- Platform admin ----------------------------------------------------------

export async function adminOverview(): Promise<AdminOverview> {
  const res = await apiClient.get<{ overview: AdminOverview } & AdminOverview>('/crm/admin/overview');
  const d = data(res);
  return d.overview ?? d;
}

export async function adminCustomers(params: { q?: string; page?: number } = {}): Promise<{ customers: AdminCustomer[]; pagination: Pagination }> {
  const res = await apiClient.get<{ customers: AdminCustomer[]; pagination: Pagination }>('/crm/admin/customers', { params });
  const d = data(res);
  return { customers: d.customers ?? [], pagination: d.pagination };
}

export async function adminCreateCustomer(payload: { name: string; email: string; password: string }) {
  const res = await apiClient.post('/crm/admin/customers', payload);
  return data<{ success: boolean; customer?: AdminCustomer; message?: string }>(res);
}

export async function adminDevices(): Promise<AdminDevice[]> {
  const res = await apiClient.get<{ devices: AdminDevice[] }>('/crm/admin/devices');
  return data(res).devices ?? [];
}

export async function adminDisconnectDevice(id: number) {
  const res = await apiClient.post(`/crm/admin/devices/${id}/disconnect`);
  return data<{ success: boolean; message?: string }>(res);
}

export async function adminAuditLogs(params: { customer_id?: number; action?: string; q?: string; page?: number } = {}): Promise<{ logs: AuditLogRow[]; actions: string[]; pagination: Pagination }> {
  const res = await apiClient.get<{ logs: AuditLogRow[]; actions: string[]; pagination: Pagination }>('/crm/admin/audit-logs', { params });
  const d = data(res);
  return { logs: d.logs ?? [], actions: d.actions ?? [], pagination: d.pagination };
}

export async function adminLoginHistory(params: { success?: boolean; q?: string; page?: number } = {}): Promise<{ rows: AdminLoginRow[]; failed_24h: number; pagination: Pagination }> {
  const res = await apiClient.get<{ rows: AdminLoginRow[]; logins?: AdminLoginRow[]; failed_24h: number; pagination: Pagination }>('/crm/admin/login-history', { params });
  const d = data(res);
  return { rows: d.rows ?? d.logins ?? [], failed_24h: d.failed_24h ?? 0, pagination: d.pagination };
}

// ---- Origins / contacts --------------------------------------------------------

export async function getMessageOrigins(days = 30): Promise<MessageOrigins> {
  const res = await apiClient.get<MessageOrigins & { success: boolean }>('/crm/message-origins', { params: { days } });
  const d = data(res);
  return {
    totals: d.totals ?? { incoming_messages: 0, with_country: 0, shared_pins: 0, business_profiles: 0, located_contacts: 0 },
    by_country: d.by_country ?? [],
    located: d.located ?? [],
    pins: d.pins ?? [],
  };
}

export async function getContacts(params: { q?: string; page?: number } = {}): Promise<{ contacts: CrmContact[]; pagination: Pagination }> {
  const res = await apiClient.get<{ contacts: CrmContact[]; pagination: Pagination }>('/crm/contacts', { params });
  const d = data(res);
  return { contacts: d.contacts ?? [], pagination: d.pagination };
}

export async function createContact(payload: { name: string; phone: string; email?: string; notes?: string }) {
  const res = await apiClient.post('/crm/contacts', payload);
  return data<{ success: boolean; contact?: CrmContact; message?: string }>(res);
}

export async function updateContact(id: number, payload: Partial<CrmContact>) {
  const res = await apiClient.put(`/crm/contacts/${id}`, payload);
  return data<{ success: boolean; contact?: CrmContact; message?: string }>(res);
}

export async function deleteContact(id: number) {
  const res = await apiClient.delete(`/crm/contacts/${id}`);
  return data<{ success: boolean; message?: string }>(res);
}
