import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatSseDecoder, readChatEvent, resolveChatEventUrl } from '../api/chatEventStream';
import type { ChatMessage } from '../api/buyerChatTypes';
import { PreferenceSuggestion } from '../pages/buyer/GuidePreferences';
import { ChatMarkdown } from '../pages/buyer/BuyerChatContent';
import { freshEvent, mergeBuyerMessages, readChatResult, safeExternalLink, safeProductImage } from '../pages/buyer/buyerChatUtils';

describe('买家回复流', () => {
  it('在拆开的 CRLF 与多行 data 中组装完整帧，忽略心跳注释', () => {
    const parser = new ChatSseDecoder();
    expect(parser.push(': pulse\r\nid: m:4\r')).toEqual([]);
    expect(parser.push('\nevent: message.delta\r\ndata: {"conversation_id":"c","message_id":"m",\r\n')).toEqual([]);
    const [frame] = parser.push('data: "seq":4,"delta":"资料"}\r\n\r\n');
    const event = readChatEvent(frame);
    expect(event).toMatchObject({ type: 'message.delta', id: 'm:4', delta: '资料', seq: 4 });
    expect(freshEvent(event!, 'c', 'm', 3)).toBe(true);
    expect(freshEvent(event!, 'c', 'm', 4)).toBe(false);
    expect(freshEvent(event!, 'other', 'm', 0)).toBe(false);
    expect(freshEvent(event!, 'c', 'other-message', 0)).toBe(false);
  });

  it('限制 Bearer 凭证只能发送给配置的服务和指定会话的流地址', () => {
    const args = ['https://api.example.test/api/v1', 'https://shop.example.test', 'c'] as const;
    expect(resolveChatEventUrl(...args, '/api/v1/conversations/c/events'))
      .toBe('https://api.example.test/api/v1/conversations/c/events');
    expect(() => resolveChatEventUrl(...args, 'https://other.example.test/api/v1/conversations/c/events')).toThrow();
    expect(() => resolveChatEventUrl(...args, '/api/v1/conversations/other/events')).toThrow();
  });
});

describe('买家历史与来源', () => {
  it('合并历史时丢弃跨会话及内部消息，并以新快照去重', () => {
    const base: ChatMessage = {
      id: '1', conversation_id: 'c', sender: { type: 'agent' }, source: 'ai',
      visibility: 'buyer', content: '旧快照', created_at: '2026-12-03T01:00:00Z',
    };
    expect(mergeBuyerMessages([base], [
      { ...base, content: '完整回复' },
      { ...base, id: '2', conversation_id: 'other' },
      { ...base, id: '3', visibility: 'internal' },
    ], 'c').map((item) => item.content)).toEqual(['完整回复']);
    expect(readChatResult({ citations: [
      { title: '采购底价', visibility: 'internal' },
      { title: '公开资料', visibility: 'public' },
    ] }).citations?.map((item) => item.title)).toEqual(['公开资料']);
  });

  it('Markdown 的原始 HTML、脚本链接和远程图片只显示为文本', () => {
    const content = [
      '<img src=x onerror=alert(1)>',
      '[脚本](javascript:alert) ![图片](https://example.test/pixel)',
      '[产品资料](https://example.test/guide) **标题**',
    ].join('\n\n');
    const rendered = renderToStaticMarkup(createElement(ChatMarkdown, { content }));
    expect(rendered).toContain('&lt;img');
    expect(rendered).not.toContain('<img');
    expect(rendered).not.toContain('href="javascript:');
    expect(rendered).toContain('href="https://example.test/guide"');
    expect(rendered).toContain('noopener noreferrer');
    expect(rendered).toContain('<strong>标题</strong>');
    expect(safeExternalLink('https://user:password@example.test')).toBeUndefined();
    expect(safeProductImage('//example.test/image')).toBeUndefined();
    expect(safeProductImage('/assets/demo.png')).toBe('/assets/demo.png');
  });
});

describe('导购偏好建议', () => {
  const props = { token: 'unused', conversationId: 'chat', busy: false, onComplete: () => undefined };
  it('展示变更前后的值和确认选项，不展示无关字段', () => {
    const html = renderToStaticMarkup(createElement(PreferenceSuggestion, { ...props, suggestion: {
      message_id: 'msg', previous: { material: '陶瓷' }, changes: { material: '玻璃', capacity_ml: 450 },
    } }));
    expect(html).toContain('陶瓷');
    expect(html).toContain('玻璃');
    expect(html).toContain('450 mL');
    expect(html).not.toContain('常用场景');
    expect(html).toContain('保存偏好');
    expect(html).toContain('暂不保存');
  });
  it('删除偏好需要确认，也可以保留原设置', () => {
    const html = renderToStaticMarkup(createElement(PreferenceSuggestion, { ...props, suggestion: {
      message_id: 'msg', previous: { usage: '通勤' }, changes: { usage: null },
    } }));
    expect(html).toContain('通勤');
    expect(html).toContain('确认删除');
    expect(html).toContain('保留原设置');
  });
});
