import { useEffect, useRef, useState } from 'react';
import { messageCursor, pollReply, terminal } from './replyRecovery';
import { buyerChatApi } from '../../api/buyerChat';
import { ApiError } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import type { GuideSuggestion, ChatMessage, ChatResult, Conversation, HumanService, SendMessage } from '../../api/buyerChatTypes';
import { ambiguousWrite, chatError, freshEvent, mergeBuyerMessages, readChatResult } from './buyerChatUtils';

interface Generation {
  id: string;
  seq: number;
  cursor?: string;
  url?: string | null;
  text: string;
  result: ChatResult;
  progress: string;
  stopping?: boolean;
  polling?: boolean;
  anchored?: boolean;
}

const progressLabels: Record<string, string> = {
  search_products: '正在查找商品',
  get_product_detail: '正在核对商品资料',
  get_store_detail: '正在核对店铺资料',
  preview_checkout: '正在试算店铺优惠',
  retrieve_knowledge: '正在查找参考资料',
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function useBuyerConversation(token: string, conversation: Conversation, listChanged: () => void) {
  const id = conversation.id;
  const [humanService, setHumanService] = useState<HumanService | null>();
  const [guideSuggestion, setGuideSuggestion] = useState<GuideSuggestion>();
  const [guideConfirmation, setGuideConfirmation] = useState<string | null>();
  const [afterSalesConfirmation, setAfterSalesConfirmation] = useState<string | null>();
  const historyRequest = useRef(0);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [olderLoading, setOlderLoading] = useState(false);
  const [before, setBefore] = useState<string | undefined>();
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [generation, setGeneration] = useState<Generation>();
  const [connection, setConnection] = useState<'connected' | 'reconnecting' | 'disconnected'>('connected');
  const [sending, setSending] = useState(false);
  const [unsent, setUnsent] = useState<SendMessage>();
  const [cancelling, setCancelling] = useState(false);
  const [markReadError, setMarkReadError] = useState(false);
  const [cancelKey, setCancelKey] = useState<string>();
  const live = useRef<Generation | undefined>(undefined);
  const stream = useRef<AbortController | undefined>(undefined);
  const lifecycle = useRef<AbortController | undefined>(undefined);
  const inFlight = useRef(false);
  const olderRequest = useRef(false);
  const readAttempt = useRef<{ id: string; key: string } | undefined>(undefined);
  const lastRead = useRef('');
  const callbacks = useRef(listChanged);
  callbacks.current = listChanged;

  function publish(run: Generation) {
    live.current = run;
    setGeneration({ ...run });
  }

  async function loadHistory(signal: AbortSignal, historyCursor?: string, allowResume = false) {
    const request = historyCursor ? 0 : ++historyRequest.current;
    const history = await buyerChatApi.history(token, id, signal, historyCursor);
    if (signal.aborted || (!historyCursor && request !== historyRequest.current)) return;
    if (request === historyRequest.current) {
      setHumanService(history.human_service);
      setGuideSuggestion(history.guide_suggestion);
      setGuideConfirmation(history.guide_confirmation);
      setAfterSalesConfirmation(history.after_sales_confirmation);
    }
    const visible = mergeBuyerMessages([], history.items, id);
    setMessages((current) => mergeBuyerMessages(current, history.items, id));
    if (historyCursor || allowResume) {
      setBefore(history.next_before === undefined
        ? history.total > visible.length ? visible[0]?.id : undefined
        : history.next_before ?? undefined);
    }
    const current = live.current;
    if (allowResume && current) {
      const snapshot = visible.find((item) => item.id === current.id);
      if (snapshot && terminal(snapshot.status)) finish(current, snapshot.status!, snapshot);
    } else if (allowResume) {
      const pending = [...visible].reverse().find((item) => item.status === 'running' && item.source === 'ai');
      if (pending) {
        const offset = messageCursor(pending);
        const run: Generation = {
          id: pending.id, seq: offset?.seq ?? -1, cursor: offset?.cursor,
          anchored: !!offset, text: pending.content, result: readChatResult(pending.result),
          progress: '正在恢复回复', polling: !offset && !!pending.content,
        };
        publish(run);
        void connect(run);
      }
    }
    return visible;
  }

  function handleReadError(cause: unknown) {
    if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
      stream.current?.abort();
      live.current = undefined;
      setGeneration(undefined);
      setGuideSuggestion(undefined);
      setMessages([]);
      setDenied(true);
    }
    setError(chatError(cause, '消息暂时无法加载，请重试。'));
  }

  async function refresh(allowResume = true) {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted) return;
    setLoading(true);
    setError('');
    try {
      await loadHistory(signal, undefined, allowResume);
      if (!signal.aborted) setDenied(false);
    } catch (cause) {
      if (!signal.aborted) handleReadError(cause);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  async function loadOlder() {
    const signal = lifecycle.current?.signal;
    if (!signal || !before || olderRequest.current) return;
    olderRequest.current = true;
    setOlderLoading(true);
    try {
      await loadHistory(signal, before);
    } catch (cause) {
      if (!signal.aborted) handleReadError(cause);
    } finally {
      olderRequest.current = false;
      if (!signal.aborted) setOlderLoading(false);
    }
  }

  function finish(run: Generation, status: string, message?: ChatMessage, failure?: string) {
    historyRequest.current++;
    stream.current?.abort();
    live.current = undefined;
    setGeneration(undefined);
    setCancelKey(undefined);
    setConnection('connected');
    if (message || run.text || Object.keys(run.result).length || status === 'failed' || status === 'cancelled') {
      setMessages((current) => mergeBuyerMessages(current, [message ?? {
        id: run.id, conversation_id: id, sender: { type: 'agent' },
        content: run.text, visibility: 'buyer', source: 'ai', created_at: new Date().toISOString(),
        result: run.result, failure_message: failure, status: status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'succeeded',
      }], id));
    }
    if (status === 'cancelled') setError('已停止生成。此前提交的业务操作仍以各自的处理结果为准。');
    if (status === 'failed') setError(failure || message?.failure_message || '本次回复生成失败，请稍后重新发送。');
    callbacks.current();
  }

  async function connect(run: Generation) {
    stream.current?.abort();
    const controller = new AbortController();
    stream.current = controller;
    const { signal } = controller;
    setConnection('connected');

    for (let attempt = 0; attempt < 3 && !signal.aborted && !run.polling; attempt += 1) {
      if (attempt > 0) {
        setConnection('reconnecting');
        await wait(attempt * 500);
        if (signal.aborted || live.current !== run) return;
      }
      try {
        for await (const event of buyerChatApi.events(token, id, run.id, run.url, run.cursor, signal)) {
          if (signal.aborted || live.current !== run) return;
          if (!freshEvent(event, id, run.id, run.seq)) continue;
          run.seq = event.seq;
          if (event.id) run.cursor = event.id;
          if (event.message_id === run.id) run.anchored = true;
          if (!run.anchored) continue;
          if (event.type === 'message.delta' && typeof event.delta === 'string') run.text += event.delta;
          if (event.type === 'message.started') run.progress = '正在组织回复';
          if (event.type === 'progress' || event.type === 'tool.started') {
            run.progress = progressLabels[event.tool ?? ''] ?? '正在处理本次咨询';
          }
          if (event.type === 'tool.completed') run.progress = '资料已返回，正在组织回复';
          if (['tool.completed', 'result', 'draft.ready'].includes(event.type)) {
            run.result = { ...run.result, ...readChatResult(event.payload) };
          }
          if (event.type === 'confirmation.required') run.progress = '服务端结果有待确认事项';
          if (event.type === 'error') run.progress = '生成过程遇到问题，正在等待最终状态';
          if (event.type === 'done' && terminal(event.status)) {
            finish(run, event.status!, undefined, event.error?.message);
            const sessionSignal = lifecycle.current?.signal;
            if (sessionSignal && !sessionSignal.aborted) {
              void loadHistory(sessionSignal).catch((error: unknown) => {
                if (!sessionSignal.aborted) handleReadError(error);
              });
            }
            return;
          }
          setConnection('connected');
          publish(run);
        }
      } catch (cause) {
        if (signal.aborted || live.current !== run) return;
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
          handleReadError(cause);
          return;
        }
        if (cause instanceof ApiError && ['STREAM_CURSOR_EXPIRED', 'INVALID_STREAM', 'INVALID_STREAM_URL'].includes(cause.code)) {
          const snapshot = await loadHistory(signal).catch((error: unknown) => {
            if (!signal.aborted && error instanceof ApiError && [401, 403, 404].includes(error.status)) {
              handleReadError(error);
            }
            return undefined;
          });
          if (signal.aborted || live.current !== run) return;
          const latest = snapshot?.find((item) => item.id === run.id);
          if (latest && terminal(latest.status)) {
            finish(run, latest.status!, latest);
            return;
          }
          const offset = messageCursor(latest);
          if (offset && latest && offset.seq >= run.seq && offset.cursor !== run.cursor) {
            run.text = latest.content;
            run.result = { ...run.result, ...readChatResult(latest.result) };
            run.seq = offset.seq;
            run.cursor = offset.cursor;
            run.anchored = true;
          } else {
            run.polling = true;
          }
        }
      }
    }
    if (!signal.aborted && live.current === run) {
      setConnection('reconnecting');
      try {
        const final = await pollReply(signal,
          async () => (await loadHistory(signal))?.find(item => item.id === run.id),
          latest => {
            const offset = messageCursor(latest);
            if (live.current !== run || (offset && offset.seq < run.seq)) return;
            if (offset) {
              run.seq = offset.seq;
              run.cursor = offset.cursor;
              run.anchored = true;
              run.polling = false;
            } else {
              if (run.text && !latest.content.startsWith(run.text)) return;
              if (latest.content) run.polling = true;
            }
            run.text = latest.content;
            run.result = { ...run.result, ...readChatResult(latest.result) };
            run.progress = '正在从历史记录同步回复…';
            setConnection('connected');
            publish(run);
          });
        if (final && !signal.aborted && live.current === run) finish(run, final.status!, final);
      } catch (cause) {
        if (!signal.aborted && live.current === run) handleReadError(cause);
      }
      if (!signal.aborted && live.current === run) setConnection('disconnected');
    }
  }

  async function send(body: SendMessage) {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || live.current || inFlight.current) return false;
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      const accepted = await buyerChatApi.send(token, id, body);
      if (signal.aborted) return true;
      setGuideSuggestion(undefined);
      const entry: ChatMessage = { id: accepted.user_message_id, conversation_id: id,
        sender: { type: 'buyer' }, content: body.content, visibility: 'buyer', source: 'human',
        created_at: new Date().toISOString() };
      setMessages((current) => mergeBuyerMessages(current, [entry], id));
      setUnsent(undefined);
      callbacks.current();
      if (accepted.assistant_message_id) {
        const run = { id: accepted.assistant_message_id, url: accepted.stream_url, seq: -1,
          text: '', result: {}, progress: '正在等待回复' };
        publish(run);
        void connect(run);
      } else {
        await loadHistory(signal).catch((cause: unknown) => { if (!signal.aborted) handleReadError(cause); });
      }
      return true;
    } catch (cause) {
      if (signal.aborted) return false;
      if (ambiguousWrite(cause)) {
        setUnsent(body);
        setError('未收到发送回执。重试会使用同一消息编号，请先核对历史。');
      } else {
        setUnsent(undefined);
        if (cause instanceof ApiError && cause.status === 409 &&
          (body.context?.guide_confirmation || body.context?.after_sales_confirmation)) {
          // Another tab may have replaced or consumed this card.
          await loadHistory(signal).catch(() => undefined);
        }
        if (!signal.aborted) handleReadError(cause);
      }
      return false;
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setSending(false);
    }
  }

  async function cancel() {
    const run = live.current;
    const signal = lifecycle.current?.signal;
    if (!run || !signal || cancelling) return;
    setCancelling(true);
    const key = cancelKey ?? newIdempotencyKey('chat-stop');
    setCancelKey(key);
    try {
      const result = await buyerChatApi.cancel(token, id, run.id, key);
      if (signal.aborted || live.current !== run) return;
      if (result.cancelled && (!result.message_id || result.message_id === run.id)) {
        run.stopping = true;
        run.progress = '已请求停止，正在核对生成状态';
        publish(run);
        if (connection === 'disconnected') void connect(run);
      } else {
        setError('服务端未确认停止请求，请刷新历史核对状态。');
      }
    } catch (cause) {
      if (!signal.aborted && live.current === run) {
        setError(chatError(cause, '暂时无法停止生成，请核对历史后重试。'));
        if (cause instanceof ApiError && cause.status === 409) void connect(run);
      }
    } finally {
      if (!signal.aborted) setCancelling(false);
    }
  }

  const latest = messages.at(-1);
  async function markRead() {
    if (!latest || latest.status === 'running' || lastRead.current === latest.id) return;
    if (readAttempt.current?.id !== latest.id) readAttempt.current = { id: latest.id, key: newIdempotencyKey('chat-read') };
    const { key } = readAttempt.current;
    const signal = lifecycle.current?.signal;
    try {
      await buyerChatApi.read(token, id, latest.id, key);
      if (signal?.aborted) return;
      lastRead.current = latest.id;
      setMarkReadError(false);
      if (conversation.unread_count > 0 || latest.sender.type === 'employee') callbacks.current();
    } catch {
      if (!signal?.aborted) setMarkReadError(true);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    void refresh();
    const timer = conversation.conversation_type === 'store_consultation' ? setInterval(() => {
      if (!live.current && !inFlight.current && document.visibilityState === 'visible') {
        void loadHistory(controller.signal).catch(() => undefined);
      }
    }, 12_000) : undefined;
    return () => { controller.abort(); stream.current?.abort(); clearInterval(timer); };
    // The parent keys this component by buyer session and conversation ID.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, id]);

  useEffect(() => {
    if (conversation.conversation_type === 'store_consultation' && latest && !generation) void markRead();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, latest?.id, latest?.status, generation?.id]);

  return {
    guideSuggestion, clearGuideSuggestion: () => setGuideSuggestion(undefined),
    messages, humanService, setHumanService, guideConfirmation, afterSalesConfirmation, loading, denied, error, generation, connection, sending, unsent, cancelling, before, olderLoading,
    markReadError, markRead, refresh, loadOlder, send, cancel,
    reconnect: () => { if (live.current) void connect(live.current); },
  };
}
