import { api } from './client';
import type { Role } from '../types';

export interface AdminStats {
  users: {
    total: number;
    buyers: number;
    sellers: number;
    admins: number;
    banned: number;
  };
  products: {
    total: number;
    active: number;
    inactive: number;
    deleted: number;
  };
  orders: {
    total: number;
    paid: number;
    revenue_cents: number;
    revenue: string;
  };
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: string;
  verified: boolean;
  profile_verified: boolean;
  created_at: string;
}

export interface Setting {
  key: string;
  value: string;
  updated_at: string;
}

export type SupportTicketStatus = 'open' | 'claimed' | 'resolved';

export interface SupportTicket {
  id: string;
  userId: string;
  conversationId: string;
  reason: string;
  intent: string | null;
  language: string;
  summary: string | null;
  sentiment: 'positive' | 'neutral' | 'negative' | null;
  analysisStatus: 'ready' | 'failed';
  status: SupportTicketStatus;
  assignedTo: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupportTicketDetail {
  ticket: SupportTicket;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface AssistantAnalytics {
  days: 7 | 30 | 90;
  volumeByDay: Array<{ date: string; count: number }>;
  outcomes: {
    answered: number;
    handoffs: number;
    resolutionRate: number | null;
    handoffRate: number | null;
  };
  intents: Array<{ intent: string; count: number }>;
  csat: { positive: number; negative: number; responses: number; score: number | null };
  performance: {
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
    inputTokens: number;
    outputTokens: number;
  };
  onlineEvaluation: {
    sampleCount: number;
    answerRelevancy: number | null;
    tone: number | null;
    languageMatchRate: number | null;
    weekly: Array<{
      weekStart: string;
      sampleCount: number;
      answerRelevancy: number | null;
      tone: number | null;
      languageMatchRate: number | null;
    }>;
  };
  topUnanswered: Array<{ question: string; intent: string; count: number }>;
}

export interface PromptVariant {
  id: string;
  name: string;
  version: number;
  instructions: string;
  trafficPercent: number;
  messages: number;
  answered: number;
  handoffs: number;
  positiveRatings: number;
  negativeRatings: number;
}

export interface KnowledgeDocument {
  id: string;
  slug: string;
  title: string;
  source: string;
  lang: string;
  audience: 'all' | 'buyer' | 'seller';
  url: string | null;
  version: number;
  updated_at: string;
  ingested_at: string;
  enabled: boolean;
  chunk_count: number;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  markdown: string;
}

export const adminApi = {
  stats: async (): Promise<AdminStats> => {
    const res = await api.get<AdminStats>('/admin/stats');
    return res.data;
  },

  listUsers: async (): Promise<AdminUser[]> => {
    const res = await api.get<AdminUser[]>('/admin/users');
    return res.data;
  },

  setUserStatus: async (id: string, status: string): Promise<void> => {
    await api.patch(`/admin/users/${id}/status`, { status });
  },

  setUserRole: async (id: string, role: Role): Promise<void> => {
    await api.patch(`/admin/users/${id}/role`, { role });
  },

  setProfileVerification: async (id: string, verified: boolean): Promise<void> => {
    await api.patch(`/admin/users/${id}/profile-verification`, { profile_verified: verified });
  },

  listSettings: async (): Promise<Setting[]> => {
    const res = await api.get<Setting[]>('/admin/settings');
    return res.data;
  },

  updateSetting: async (key: string, value: string): Promise<Setting> => {
    const res = await api.put<Setting>(`/admin/settings/${key}`, { value });
    return res.data;
  },

  listSupportTickets: async (status?: SupportTicketStatus): Promise<SupportTicket[]> => {
    const res = await api.get<{ tickets: SupportTicket[] }>('/admin/support-tickets', {
      params: status ? { status } : undefined,
    });
    return res.data.tickets;
  },

  getSupportTicket: async (id: string): Promise<SupportTicketDetail> => {
    const res = await api.get<SupportTicketDetail>(`/admin/support-tickets/${id}`);
    return res.data;
  },

  claimSupportTicket: async (id: string): Promise<void> => {
    await api.post(`/admin/support-tickets/${id}/claim`);
  },

  replyToSupportTicket: async (id: string, message: string): Promise<void> => {
    await api.post(`/admin/support-tickets/${id}/replies`, { message });
  },

  resolveSupportTicket: async (id: string): Promise<void> => {
    await api.post(`/admin/support-tickets/${id}/resolve`);
  },

  assistantAnalytics: async (days: 7 | 30 | 90 = 30): Promise<AssistantAnalytics> => {
    const res = await api.get<AssistantAnalytics>('/admin/assistant-analytics', { params: { days } });
    return res.data;
  },

  listPromptVariants: async (): Promise<PromptVariant[]> => {
    const res = await api.get<{ variants: PromptVariant[] }>('/admin/assistant-prompts');
    return res.data.variants;
  },

  createPromptVariant: async (name: string, instructions: string): Promise<PromptVariant> => {
    const res = await api.post<PromptVariant>('/admin/assistant-prompts', { name, instructions });
    return res.data;
  },

  setPromptTraffic: async (allocations: Array<{ id: string; trafficPercent: number }>): Promise<void> => {
    await api.put('/admin/assistant-prompts/traffic', { allocations });
  },

  listKnowledgeDocuments: async (): Promise<KnowledgeDocument[]> => {
    const res = await api.get<{ documents: KnowledgeDocument[] }>('/admin/knowledge-documents');
    return res.data.documents;
  },

  getKnowledgeDocument: async (slug: string): Promise<KnowledgeDocumentDetail> => {
    const res = await api.get<KnowledgeDocumentDetail>(`/admin/knowledge-documents/${slug}`);
    return res.data;
  },

  saveKnowledgeDocument: async (slug: string, markdown: string): Promise<KnowledgeDocumentDetail> => {
    const res = await api.put<KnowledgeDocumentDetail>(`/admin/knowledge-documents/${slug}`, { markdown });
    return res.data;
  },

  setKnowledgeDocumentEnabled: async (slug: string, enabled: boolean): Promise<void> => {
    await api.patch(`/admin/knowledge-documents/${slug}/status`, { enabled });
  },
};
