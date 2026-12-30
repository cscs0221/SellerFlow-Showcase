import { ApiError } from '../../api/client';
import type { ChatMessage } from '../../api/buyerChatTypes';

export function terminal(status?: string) {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

export function messageCursor(message?: ChatMessage) {
  if (!message) return undefined;
  const seq = message.seq ?? Number(message.last_event_id?.split(':').at(-1));
  if (!Number.isSafeInteger(seq) || seq < 0) return undefined;
  return { seq, cursor: message.last_event_id || `${message.id}:${seq}` };
}

function pause(signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(stop, ms);
    function stop() {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve();
    }
    signal.addEventListener('abort', stop, { once: true });
  });
}

// Allow the server's 75-second generation window plus one final history read.
// Never send the original request again just because the stream was interrupted.
export async function pollReply(
  signal: AbortSignal, read: () => Promise<ChatMessage | undefined>,
  update: (message: ChatMessage) => void,
) {
  const deadline = Date.now() + 80_000;
  let failures = 0;
  for (let attempt = 0; !signal.aborted; attempt++) {
    let message: ChatMessage | undefined;
    try {
      message = await read();
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) throw cause;
    }
    if (signal.aborted) return;
    if (message) {
      if (terminal(message.status)) return message;
      update(message);
      failures = 0;
    } else if (++failures >= 3) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal.aborted) return;
    await pause(signal, Math.min(remaining, attempt < 3 ? 1000 : 3000));
  }
}
