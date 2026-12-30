import { employeeRequest } from './employeeRequest';

export type ProcurementContext = { kind: 'plan' | 'order' | 'alert' | 'product'; target_id: string };
export type ProcurementSource = {
  kind: ProcurementContext['kind'] | 'inventory' | 'alerts' | 'plans' | 'orders';
  label: string;
  id?: string;
};
export interface ProcurementThread {
  id: string;
  title: string;
  last_message_at: string;
}
export interface ProcurementMessage {
  id: string;
  role: 'user' | 'assistant';
  status?: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | null;
  text: string;
  created_at: string;
  sources: ProcurementSource[];
  model_used: boolean;
}

const threads = '/ops/procurement-assistant/conversations';
const messages = (id: string) => threads + '/' + encodeURIComponent(id) + '/messages';

export const procurementAssistantApi = {
  list(token: string, context?: ProcurementContext) {
    return employeeRequest<{
      items: ProcurementThread[];
      context: { kind: ProcurementContext['kind']; id: string; title: string } | null;
    }>(threads, token, { query: context });
  },
  create(token: string, threadId: string, context?: ProcurementContext) {
    return employeeRequest<ProcurementThread>(threads, token, {
      method: 'POST', body: { thread_id: threadId, ...context },
    });
  },
  history(token: string, threadId: string, before?: string) {
    return employeeRequest<{ items: ProcurementMessage[]; next_before?: string | null }>(messages(threadId), token, {
      query: { before },
    });
  },
  send(token: string, threadId: string, id: string, content: string) {
    return employeeRequest<{ assistant_message_id: string }>(messages(threadId), token, {
      method: 'POST', body: { client_message_id: id, content },
    });
  },
};
