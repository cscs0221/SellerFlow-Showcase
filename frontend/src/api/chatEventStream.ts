import { API_BASE_URL, ApiError, emitUnauthorized } from './client';
import type { ChatEvent } from './buyerChatTypes';

export interface SseFrame {
  id?: string;
  type: string;
  data: string;
}

/** The frame boundary can arrive across chunks, including the LF in CRLF. */
export class ChatSseDecoder {
  private text = '';
  private fields: string[] = [];

  push(chunk: string): SseFrame[] {
    this.text += chunk;
    const output: SseFrame[] = [];
    let newline: RegExpExecArray | null;
    while ((newline = /\r\n|[\r\n]/.exec(this.text))) {
      if (newline[0] === '\r' && newline.index === this.text.length - 1) break;
      const line = this.text.slice(0, newline.index);
      this.text = this.text.slice(newline.index + newline[0].length);
      if (line) {
        if (!line.startsWith(':')) this.fields.push(line);
      } else {
        const frame = this.frame();
        this.fields = [];
        if (frame) output.push(frame);
      }
    }
    return output;
  }

  private frame(): SseFrame | undefined {
    const data: string[] = [];
    let id: string | undefined;
    let type = 'message';
    for (const line of this.fields) {
      const colon = line.indexOf(':');
      const key = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (key === 'data') data.push(value);
      if (key === 'id' && !value.includes('\0')) id = value;
      if (key === 'event' && value) type = value;
    }
    return data.length ? { id, type, data: data.join('\n') } : undefined;
  }
}

export function readChatEvent(frame: SseFrame): ChatEvent | undefined {
  let value: unknown;
  try { value = JSON.parse(frame.data); } catch { return undefined; }
  if (!value || typeof value !== 'object') return undefined;
  const body = value as Partial<ChatEvent>;
  if (typeof body.conversation_id !== 'string' ||
      typeof body.seq !== 'number' || !Number.isSafeInteger(body.seq) || body.seq < 0) return undefined;
  return { ...body, conversation_id: body.conversation_id, seq: body.seq, type: frame.type, id: frame.id };
}

export function resolveChatEventUrl(
  apiBase: string, origin: string, conversationId: string, supplied?: string | null,
): string {
  const expected = new URL(`${apiBase}/conversations/${encodeURIComponent(conversationId)}/events`, origin);
  const received = supplied ? new URL(supplied, expected) : expected;
  if (received.origin !== expected.origin || received.pathname !== expected.pathname ||
      received.username || received.password || received.hash || !/^https?:$/.test(received.protocol)) {
    throw new ApiError(0, 'INVALID_STREAM_URL', '回复连接地址无效，可刷新历史查看消息。');
  }
  return received.href;
}

export async function* readChatStream(
  token: string, id: string, streamUrl: string | null | undefined, cursor: string | undefined, signal: AbortSignal,
  messageId?: string,
): AsyncGenerator<ChatEvent> {
  const url = new URL(resolveChatEventUrl(API_BASE_URL, window.location.origin, id, streamUrl));
  if (messageId) url.searchParams.set('message_id', messageId);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const restartTimeout = () => {
    clearTimeout(timeout);
    timeout = setTimeout(abort, 45_000);
  };
  restartTimeout();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, {
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}`,
        ...(cursor ? { 'Last-Event-ID': cursor } : {}) },
      signal: controller.signal, redirect: 'error', cache: 'no-store',
    });
    if (response.status === 401) emitUnauthorized('buyer', token);
    if (!response.ok) {
      const code = response.status === 409 || response.status === 410 ? 'STREAM_CURSOR_EXPIRED' : 'STREAM_HTTP_ERROR';
      throw new ApiError(response.status, code, response.status === 403 || response.status === 404
        ? '无法访问该会话的回复连接。' : '回复连接暂时不可用。');
    }
    if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
      throw new ApiError(0, 'INVALID_STREAM', '服务未返回有效的流式回复。');
    }

    reader = response.body.getReader();
    const parser = new ChatSseDecoder();
    const text = new TextDecoder();
    while (!controller.signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) break;
      restartTimeout();
      for (const frame of parser.push(text.decode(chunk.value, { stream: true }))) {
        const event = readChatEvent(frame);
        if (event?.conversation_id === id) yield event;
      }
    }
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  }
}
