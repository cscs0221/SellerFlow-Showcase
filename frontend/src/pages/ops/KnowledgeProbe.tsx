import { ExperimentOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Drawer, Empty, Input, Space, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { employeeRequest } from '../../api/employeeRequest';
import { ApiError } from '../../api/client';

const labels = { hybrid: '重排结果', baseline: '重排前', rrf: 'RRF 融合', lexical: '关键词', semantic: '向量' };
const warnings = {
  empty: '当前范围没有已生成向量的资料，仅使用关键词检索。',
  disabled: '向量检索已关闭，仅使用关键词检索。',
  unavailable: '向量服务暂不可用，已切换到关键词检索。',
};
type Method = keyof typeof labels;
interface Probe {
  retrieval_query: string;
  rankings: Record<Method, { chunk_id: string; title: string; snippet: string; version: string }[]>;
  vector_status: 'ready' | keyof typeof warnings;
  elapsed_ms: number;
}

export function KnowledgeProbe({ token, productId }: { token: string; productId?: string }) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Probe>();
  const [error, setError] = useState('');

  async function run() {
    if (busy || !question.trim()) return;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      setResult(await employeeRequest<Probe>('/ops/knowledge/probe', token, {
        method: 'POST', body: { question: question.trim(), product_id: productId }, timeoutMs: 20_000,
      }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '检索失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Button icon={<ExperimentOutlined />} onClick={() => setOpen(true)}>检索测试</Button>
    <Drawer open={open} title={productId ? '检索测试 · 当前商品' : '检索测试 · 本店商品'}
      size={580} onClose={() => setOpen(false)}>
      <p className="dim">仅检索在售商品的有效公开资料。测试不会生成回复或发送消息。</p>
      <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <Space.Compact block>
          <Input value={question} maxLength={300} disabled={busy} aria-label="模拟买家提问"
            placeholder="例如，450 毫升双层玻璃杯可以放洗碗机吗？"
            onChange={(e) => { setQuestion(e.target.value); setError(''); setResult(undefined); }} />
          <Button type="primary" htmlType="submit" icon={<SearchOutlined />} loading={busy}
            disabled={!question.trim()}>检索</Button>
        </Space.Compact>
      </form>
      {error && <Alert type="error" showIcon title={error} />}
      {result && <>
        <p style={{ overflowWrap: 'anywhere' }}><b>实际检索词</b>　{result.retrieval_query}</p>
        <p className="dim">本次检索用时 {result.elapsed_ms} ms · 每种方式最多展示 3 份资料</p>
        {result.vector_status !== 'ready' && <Alert showIcon type="warning" title={warnings[result.vector_status]} />}
        <Tabs items={(Object.keys(labels) as Method[]).map((method) => ({
          key: method, label: labels[method],
          disabled: (method === 'semantic' || method === 'rrf') && result.vector_status !== 'ready',
          children: <>
            {method === 'hybrid' && <p className="dim">同一商品先按正文相关性排序，再按文档去重。排名变化以「重排前」为准。</p>}
            {method === 'baseline' && <p className="dim">使用相同检索词和候选资料，仅做融合、文档去重和同系列容量匹配。</p>}
            {!result.rankings[method].length && <Empty description="没有匹配的公开资料" />}
            {result.rankings[method].map((hit, i) => {
              const previous = result.rankings.baseline.findIndex((row) => row.chunk_id === hit.chunk_id);
              return <Card key={hit.chunk_id} size="small" style={{ marginBottom: 12, overflowWrap: 'anywhere' }}>
                <Tag color="cyan">{i + 1}</Tag><b>{hit.title}</b> · {hit.version}
                {method === 'hybrid' && previous !== i && <Tag color="blue">
                  {previous < 0 ? '新进前三' : '原第 ' + (previous + 1) + ' 名'}</Tag>}
                <div style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>{hit.snippet}</div>
              </Card>;
            })}
          </>,
        }))} />
      </>}
    </Drawer>
  </>;
}
