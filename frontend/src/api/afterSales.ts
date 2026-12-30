import { isMockMode } from './client';
import { employeeRequest } from './employeeRequest';
import { newIdempotencyKey } from './idempotency';
import type {
  AfterSalesListFilters,
  AfterSalesTicket,
  AfterSalesTicketDetail,
  AfterSalesProgressAction,
  ChannelCheckRequest,
  ChannelCheckResult,
  ResolutionRequest,
  ResolutionResult, OpsServiceContext, OpsAssignRequest, OpsReplyRequest, OpsServiceMessage,
  OpsDraftRequest, OpsDraftResult, OpsRefundRequest, OpsRefundResult, OpsReturnRequest, OpsReturnResult,
  ServiceQueueFilters, ServiceQueueTicket,
} from './afterSalesTypes';
import type { Page } from './opsProcurementTypes';
import {
  mockCheckAfterSalesChannel,
  mockConfirmAfterSalesResolution,
  mockGetAfterSalesDetail,
  mockListAfterSales, mockAfterSalesServiceContext, mockAssignAfterSales, mockSendAfterSalesReply,
  mockDraftAfterSalesReply, mockStartAfterSalesRefund, mockRegisterAfterSalesReturn, mockCloseAfterSales, mockListServiceTickets,
} from './mockAfterSales';

const afterSalesPath = (id: string) => `/ops/after-sales/${encodeURIComponent(id)}`;
const servicePath = (id: string) => `/ops/service/tickets/${encodeURIComponent(id)}`;

export const afterSalesApi = {
  async listTickets(
    token: string,
    filters: AfterSalesListFilters = {},
    pageSize = 100,
  ): Promise<Page<AfterSalesTicket>> {
    if (isMockMode) return mockListAfterSales(token, filters, pageSize);
    return employeeRequest<Page<AfterSalesTicket>>('/ops/after-sales', token, {
      query: { ...filters, page: filters.page ?? 1, page_size: pageSize },
    });
  },

  async getTicketDetail(
    token: string,
    ticketId: string,
  ): Promise<AfterSalesTicketDetail> {
    if (isMockMode) return mockGetAfterSalesDetail(token, ticketId);
    return employeeRequest<AfterSalesTicketDetail>(
      `/ops/after-sales/${encodeURIComponent(ticketId)}`,
      token,
    );
  },

  updateProgress(token: string, id: string, action: AfterSalesProgressAction, note: string, key: string) {
    return employeeRequest<AfterSalesTicketDetail>(`${afterSalesPath(id)}/progress`, token, {
      method: 'POST', body: { action, note }, idempotencyKey: key,
    });
  },

  async confirmResolution(
    token: string,
    ticketId: string,
    payload: ResolutionRequest,
    idempotencyKey = newIdempotencyKey('afs-confirm'),
  ): Promise<ResolutionResult> {
    if (isMockMode) {
      return mockConfirmAfterSalesResolution(
        token,
        ticketId,
        payload,
        idempotencyKey,
      );
    }
    return employeeRequest<ResolutionResult>(
      `/ops/after-sales/${encodeURIComponent(ticketId)}/resolution`,
      token,
      {
        method: 'POST',
        body: payload,
        idempotencyKey,
      },
    );
  },

  async checkChannel(
    token: string,
    ticketId: string,
    payload: ChannelCheckRequest,
    idempotencyKey = newIdempotencyKey('afs-channel-check'),
  ): Promise<ChannelCheckResult> {
    if (isMockMode) {
      return mockCheckAfterSalesChannel(
        token,
        ticketId,
        payload,
        idempotencyKey,
      );
    }
    return employeeRequest<ChannelCheckResult>(
      `/ops/after-sales/${encodeURIComponent(ticketId)}/channel-check`,
      token,
      {
        method: 'POST',
        body: payload,
        idempotencyKey,
      },
    );
  },

  listServiceTickets(token: string, filters: ServiceQueueFilters) {
    if (isMockMode) return mockListServiceTickets(token, filters);
    return employeeRequest<Page<ServiceQueueTicket>>('/ops/service/tickets', token, {
      query: { ...filters, page_size: 20 },
    });
  },

  getServiceContext(token: string, id: string) {
    if (isMockMode) return mockAfterSalesServiceContext(token, id);
    return employeeRequest<OpsServiceContext>(servicePath(id), token);
  },

  assign(token: string, id: string, body: OpsAssignRequest, key: string) {
    if (isMockMode) return mockAssignAfterSales(token, id, body, key);
    return employeeRequest<OpsServiceContext>(`${servicePath(id)}/assign`, token, {
      method: 'POST', body, idempotencyKey: key,
    });
  },

  reply(token: string, id: string, body: OpsReplyRequest, key: string) {
    if (isMockMode) return mockSendAfterSalesReply(token, id, body, key);
    return employeeRequest<OpsServiceMessage>(`${servicePath(id)}/messages`, token, {
      method: 'POST', body, idempotencyKey: key,
    });
  },

  polishReply(token: string, id: string, content: string) {
    return employeeRequest<{ content: string }>(`${servicePath(id)}/reply-polish`, token, {
      method: 'POST', body: { content }, timeoutMs: 32_000,
    });
  },

  getDraft(token: string, id: string, body: OpsDraftRequest, key: string) {
    if (isMockMode) return mockDraftAfterSalesReply(token, id, body);
    return employeeRequest<OpsDraftResult>(`${servicePath(id)}/reply-drafts`, token, {
      method: 'POST', body, idempotencyKey: key,
    });
  },

  refund(token: string, id: string, body: OpsRefundRequest, key: string) {
    if (isMockMode) return mockStartAfterSalesRefund(token, id, body, key);
    return employeeRequest<OpsRefundResult>(`${afterSalesPath(id)}/refunds`, token, {
      method: 'POST', body, idempotencyKey: key,
    });
  },

  registerReturn(token: string, id: string, body: OpsReturnRequest, key: string) {
    if (isMockMode) return mockRegisterAfterSalesReturn(token, id, body, key);
    return employeeRequest<OpsReturnResult>(`${afterSalesPath(id)}/returns`, token, {
      method: 'POST', body, idempotencyKey: key,
    });
  },

  close(token: string, id: string, body: { reason?: string }, key: string) {
    if (isMockMode) return mockCloseAfterSales(token, id, body, key);
    return employeeRequest<AfterSalesTicket>(`${afterSalesPath(id)}/close`, token, {
      method: 'POST', body, idempotencyKey: key,
    });
  },
};
