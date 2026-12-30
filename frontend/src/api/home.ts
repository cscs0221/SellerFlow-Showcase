import { isMockMode, request } from './client';
import type { BuyerHomeData, WorkbenchData } from './homeTypes';
import {
  mockBuyerHome,
  mockClearBuyerRecentSearches,
  mockOpsWorkbench,
  getMockOpsContext,
} from './mock';
import { mockConsultationTickets } from './mockBuyerChat';

export const buyerHomeApi = {
  async getHome(token: string, recentLimit = 8, browseCountry?: string): Promise<BuyerHomeData> {
    if (isMockMode) return mockBuyerHome(token, recentLimit);
    const query = new URLSearchParams({ recent_limit: String(recentLimit) });
    if (browseCountry) query.set('browse_country', browseCountry);
    return request<BuyerHomeData>(`/buyer/home?${query.toString()}`, {
      token,
      portal: 'buyer',
    });
  },

  async clearRecentSearches(token: string): Promise<null> {
    if (isMockMode) return mockClearBuyerRecentSearches(token);
    return request<null>('/buyer/recent-searches', {
      method: 'DELETE',
      token,
      portal: 'buyer',
    });
  },
};

export const opsWorkbenchApi = {
  async getWorkbench(token: string): Promise<WorkbenchData> {
    if (isMockMode) {
      const data = await mockOpsWorkbench(token);
      const { store } = getMockOpsContext(token);
      const pending = mockConsultationTickets(store.id).filter((ticket) => ticket.status === 'waiting_assignment');
      return {
        ...data,
        todos: [...data.todos, ...pending.map((ticket) => ({
          id: `service:${ticket.id}`,
          module: 'service' as const,
          title: '人工咨询待接入',
          status: ticket.status,
          target_type: 'service_ticket',
          target_id: ticket.id,
          data_as_of: ticket.updated_at,
          simulated: true,
        }))],
      };
    }
    return request<WorkbenchData>('/ops/workbench', {
      token,
      portal: 'employee',
    });
  },
};
