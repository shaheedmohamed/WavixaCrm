import { apiClient } from './api';
import {
  SellerBotCoachMessage,
  SellerBotKnowledgeItem,
  SellerBotOrder,
  SellerBotSessionDevice,
  SellerBotSettings,
} from '../types/crm';

export interface SellerBotSettingsResponse {
  success: boolean;
  settings: SellerBotSettings[];
  sessions: SellerBotSessionDevice[];
}

export interface SellerBotStoreTestResponse {
  ok: boolean;
  success?: boolean;
  message?: string;
  sample?: { id?: string | number | null; name: string; price?: unknown }[];
}

export const sellerBotService = {
  async getSettings(): Promise<SellerBotSettingsResponse> {
    const res = await apiClient.get('/crm/seller-bot/settings');
    return res.data;
  },

  async saveSettings(payload: Partial<SellerBotSettings> & { session_id: number; store_api_key?: string }) {
    const res = await apiClient.post('/crm/seller-bot/settings', payload);
    return res.data as { success: boolean; settings: SellerBotSettings };
  },

  async testStore(sessionId?: number): Promise<SellerBotStoreTestResponse> {
    const res = await apiClient.post('/crm/seller-bot/test-store', sessionId ? { session_id: sessionId } : {});
    return res.data;
  },

  async listKnowledge(page = 1) {
    const res = await apiClient.get('/crm/seller-bot/knowledge', { params: { page } });
    return res.data as {
      success: boolean;
      items: { data: SellerBotKnowledgeItem[]; last_page?: number; current_page?: number };
    };
  },

  async saveKnowledge(payload: {
    id?: number;
    kind?: string;
    title: string;
    content: string;
    is_enabled?: boolean;
  }) {
    const res = await apiClient.post('/crm/seller-bot/knowledge', payload);
    return res.data as { success: boolean; item: SellerBotKnowledgeItem };
  },

  async deleteKnowledge(id: number) {
    const res = await apiClient.delete(`/crm/seller-bot/knowledge/${id}`);
    return res.data as { success: boolean };
  },

  async coachHistory() {
    const res = await apiClient.get('/crm/seller-bot/coach');
    return res.data as { success: boolean; messages: SellerBotCoachMessage[] };
  },

  async coachSend(message: string) {
    const res = await apiClient.post('/crm/seller-bot/coach', { message });
    return res.data as {
      success: boolean;
      reply: string;
      learned: { id: number; title: string }[];
    };
  },

  async listOrders(params: { status?: string; page?: number } = {}) {
    const res = await apiClient.get('/crm/seller-bot/orders', { params });
    return res.data as {
      success: boolean;
      orders: { data: SellerBotOrder[]; last_page?: number };
    };
  },

  async updateOrderStatus(id: number, status: string, cancel_reason?: string) {
    const res = await apiClient.put(`/crm/seller-bot/orders/${id}`, { status, cancel_reason });
    return res.data as { success: boolean; order: SellerBotOrder };
  },
};
