import api from "./client";

export interface ChatbotSettings {
  api_key_configured: boolean;
  system_prompt: string;
}

export const settingsApi = {
  getAll: () => api.get<Record<string, string>>("/api/settings/"),
  get:    (key: string) => api.get<{ key: string; value: string | null }>(`/api/settings/${key}`),
  set:    (key: string, value: string) => api.put(`/api/settings/${key}`, { value }),
  getChatbot: () => api.get<ChatbotSettings>("/api/settings/chatbot"),
  updateChatbot: (data: { api_key?: string; system_prompt: string }) =>
    api.put<ChatbotSettings>("/api/settings/chatbot", data),
};
