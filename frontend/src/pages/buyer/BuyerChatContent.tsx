import { FileTextOutlined, ShopOutlined } from '@ant-design/icons';
import { Button, Drawer } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { BundleItem, ChatResult, Citation } from '../../api/buyerChatTypes';
import type { Money, ProductSummary } from '../../api/homeTypes';
import { buildProductPath, formatMoney, formatQueryTime, formatRating, getStockPresentation } from './buyerHomeUtils';
import { safeExternalLink, safeProductImage } from './buyerChatUtils';

function inline(text: string, linkify: boolean) {
  const parts: ReactNode[] = [];
  const tokens = /(!?\[([^\]\n]*)\]\(([^\s)]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`)/g;
  let cursor = 0;
  for (const match of text.matchAll(tokens)) {
    const index = match.index;
    parts.push(text.slice(cursor, index));
    const [raw, , label, target, bold, code] = match;
    const href = linkify && !raw.startsWith('!') ? safeExternalLink(target) : undefined;
    if (href) parts.push(<a key={index} href={href} target="_blank" rel="noopener noreferrer">{label}</a>);
    else if (!linkify && label !== undefined && !raw.startsWith('!')) parts.push(label);
    else if (bold) parts.push(<strong key={index}>{bold}</strong>);
    else if (code) parts.push(<code key={index}>{code}</code>);
    else parts.push(raw);
    cursor = index + raw.length;
  }
  parts.push(text.slice(cursor));
  return parts;
}

const bullet = /^\s*[-*]\s+/;
const ordered = /^\s*\d+[.)]\s+/;

function tableCells(line = '') {
  if (!line.includes('|')) return [];
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
}

/** Render messages as text and safe React elements. */
export function ChatMarkdown({ content, plainReferences = false }: { content: string; plainReferences?: boolean }) {
  const visible = plainReferences ? content
    .replace(/库存为\*{0,2}模拟库存\*{0,2}[，,]\s*不是真实可履约数量/g, '库存以结算时为准')
    .replaceAll('模拟库存', '库存').replaceAll('模拟评分', '评分')
    .replace(/\[\d{1,2}\](?!\()/g, '') : content;
  const lines = visible.trim().split(/\r?\n/);
  const blocks: ReactNode[] = [];
  const render = (value: string) => inline(value, !plainReferences);
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(<p key={blocks.length}>{render(paragraph.join('\n'))}</p>);
    paragraph = [];
  };

  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    const header = tableCells(line);
    const divider = tableCells(lines[index + 1]);
    if (header.length > 1 && header.length === divider.length && divider.every((cell) => /^:?-{3,}:?$/.test(cell))) {
      flush();
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length) {
        const cells = tableCells(lines[index]);
        if (cells.length !== header.length) break;
        rows.push(cells);
        index += 1;
      }
      blocks.push(<div className="sf-chat-table" key={blocks.length}>
        <table>
          <thead><tr>{header.map((cell, column) => <th key={column} scope="col">{render(cell)}</th>)}</tr></thead>
          <tbody>{rows.map((row, number) => <tr key={number}>
            {row.map((cell, column) => <td key={column}>{render(cell)}</td>)}
          </tr>)}</tbody>
        </table>
      </div>);
      continue;
    }

    const marker = bullet.test(line) ? bullet : ordered.test(line) ? ordered : undefined;
    if (marker) {
      flush();
      const List = marker === bullet ? 'ul' : 'ol';
      const items: string[] = [];
      while (index < lines.length && marker.test(lines[index])) {
        items.push(lines[index].replace(marker, ''));
        index += 1;
      }
      blocks.push(<List key={blocks.length}>{items.map((item, number) => <li key={number}>{render(item)}</li>)}</List>);
      continue;
    }
    if (line.trim()) paragraph.push(line);
    else flush();
    index += 1;
  }
  flush();
  return <div className="sf-chat-markdown">{blocks}</div>;
}

export function formatChatMoney(value?: Money) {
  if (!value || typeof value.currency !== 'string' || typeof value.amount !== 'string') return '未返回';
  return `${value.currency} ${value.amount}`;
}

export function ChatProductCard({ product, children, linkTitle = true }: {
  product: ProductSummary; children?: ReactNode; linkTitle?: boolean;
}) {
  const src = safeProductImage(product.image_url);
  return <div className="sf-chat-product">
    {src ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" />
      : <div className="sf-chat-product-placeholder"><ShopOutlined /></div>}
    <div>
      {linkTitle
        ? <Link className="link strong" to={buildProductPath(product.id, product.family?.slug)} state={{ variantId: product.id, capacityMl: product.capacity_ml }}>
          {product.title || product.id}
        </Link>
        : <strong>{product.title}</strong>}
      <div className="f11 dim">{product.store?.name ?? '店铺未返回'} · {product.internal_sku ?? 'SKU 未返回'}</div>
      <div className="f12 mt4">
        <b>{formatMoney(product.price)}</b>
        <span className="dim"> · {getStockPresentation(product).label}</span>
      </div>
      {product.simulated_rating != null && <span className="f11 dim">{formatRating(product.simulated_rating)}</span>}
      {children}
    </div>
  </div>;
}

export function ChatCitations({ citations }: { citations: Citation[] }) {
  const [selected, setSelected] = useState<Citation>();
  const visible = citations.filter((item) => item && (!item.visibility || ['buyer', 'public'].includes(item.visibility)));
  if (!visible.length) return null;
  const href = safeExternalLink(selected?.url);
  return <>
    <div className="sf-buyer-citations" aria-label="资料引用">
      {visible.map((item, index) => <Button size="small" key={`${item.document_id ?? ''}:${item.chunk_id ?? ''}:${index}`}
        icon={<FileTextOutlined />} onClick={() => setSelected(item)}>
        {item.rank ? `[${item.rank}] ` : ''}{item.title ?? '查看来源'}{item.version ? ` · ${item.version}` : ''}
      </Button>)}
    </div>
    <Drawer open={!!selected} onClose={() => setSelected(undefined)} title={selected?.title || '引用来源'} size="default">
      {selected && <>
        <dl className="sf-chat-source-detail">
          <dt>版本</dt><dd>{selected.version ?? '未返回'}</dd>
          <dt>来源</dt><dd>{selected.source ?? '未返回'}</dd>
          {selected.updated_at && <><dt>更新时间</dt><dd>{formatQueryTime(selected.updated_at)}</dd></>}
        </dl>
        {selected.snippet && <blockquote>{selected.snippet}</blockquote>}
        {href && <a className="link" href={href} target="_blank" rel="noopener noreferrer">查看原始资料</a>}
      </>}
    </Drawer>
  </>;
}

export function ChatSuggestions({ result, busy, preview }: {
  result?: ChatResult; busy: boolean; preview: (items: BundleItem[]) => void;
}) {
  const products = result?.products ?? [];
  const bundle = result?.bundle;
  const estimate = result?.preview;
  const expiry = estimate?.expires_at ? Date.parse(estimate.expires_at) : NaN;
  const [expiredAt, setExpiredAt] = useState<number>();
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    let timer: ReturnType<typeof setTimeout>;
    const checkExpiry = () => {
      clearTimeout(timer);
      const remaining = expiry - Date.now();
      if (remaining <= 0) setExpiredAt(expiry);
      else timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    };
    checkExpiry();
    window.addEventListener('focus', checkExpiry);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', checkExpiry);
    };
  }, [expiry]);
  const expired = expiredAt === expiry || (Number.isFinite(expiry) && expiry <= Date.now());
  return <aside className="sf-buyer-assist" aria-label="购买建议">
    <div className="rail-block">
      <div className="rail-head"><b>购买建议</b></div>
      <div className="rail-body">
        {!products.length && !bundle && !estimate && <p className="f12 dim">有匹配的商品时会显示在这里。</p>}
        {products.map(({ product, reason, source }, index) => <ChatProductCard key={`${product.id}:${index}`} product={product}>
          {reason && <div className="f12 mt4">{reason}</div>}
          {source && <div className="f11 dim mt4">来源 {source}</div>}
        </ChatProductCard>)}
        {bundle && bundle.items.length > 0 && <section className="sf-chat-bundle">
          <b>{bundle.title || '推荐组合'}</b>
          {bundle.items.map((line, index) => <div className="sumline" key={`${line.product_id}:${index}`}>
            <Link to={buildProductPath(line.product_id)}>{line.product?.title ?? line.product_id}</Link>
            <b>× {line.quantity}</b>
          </div>)}
          <Button type="primary" size="small" disabled={busy} onClick={() => preview(bundle.items)}>
            {estimate ? '重新试算' : '核对组合并试算'}
          </Button>
        </section>}
        {estimate && <section className="sf-chat-bundle">
          <div className="row-between wrap gap8"><b>店铺优惠试算</b>
            {estimate.simulated && <span className="tag gray">模拟试算</span>}</div>
          {estimate.stores.map((group, index) => <div className="sf-chat-estimate" key={`${group.store.id}:${index}`}>
            <b>{group.store.name}</b>
            <div className="sumline"><span>原价</span><b>{formatChatMoney(group.subtotal)}</b></div>
            <div className="sumline"><span>优惠</span><b>{formatChatMoney(group.discount)}</b></div>
            <div className="sumline total"><span>应付（试算）</span><b>{formatChatMoney(group.payable)}</b></div>
            {Array.isArray(group.conditions) && group.conditions.map((value, i) => <div className="f11 dim" key={i}>{value}</div>)}
            {Array.isArray(group.excluded_reasons) && group.excluded_reasons.map((value, i) => <div className="f11 dim" key={i}>{value}</div>)}
          </div>)}
          <div className="f11 dim mt8">有效期 {Number.isFinite(expiry) && estimate.expires_at ? formatQueryTime(estimate.expires_at) : '未返回'}
            {expired && ' · 已过期，请重新试算'}</div>
          <div className="f11 dim">结算前将重新校验价格、优惠和库存。</div>
        </section>}
      </div>
    </div>
  </aside>;
}
