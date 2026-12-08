import { api } from './client';

export interface PublicSettings {
  max_images_per_product: number;
  assistant_prompt_rollout_enabled: boolean;
}

export const settingsApi = {
  getPublic: async (): Promise<PublicSettings> => {
    const res = await api.get<PublicSettings>('/settings/public');
    return res.data;
  },
};
