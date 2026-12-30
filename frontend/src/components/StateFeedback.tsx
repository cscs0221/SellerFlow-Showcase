import {
  CloseCircleOutlined,
  InboxOutlined,
  LockOutlined,
  LoadingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Spin } from 'antd';
import type { ReactNode } from 'react';

export type FeedbackKind =
  | 'loading'
  | 'empty'
  | 'error'
  | 'denied'
  | 'processing';

const ICONS = {
  empty: InboxOutlined,
  error: CloseCircleOutlined,
  denied: LockOutlined,
  processing: SyncOutlined,
};

export function StateFeedback({
  kind,
  title,
  description,
  action,
  compact = false,
}: {
  kind: FeedbackKind;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  const Icon = kind === 'loading' ? LoadingOutlined : ICONS[kind];
  return (
    <div
      className={`empty sf-state${compact ? ' sf-state-compact' : ''}`}
      role={kind === 'loading' ? 'status' : 'alert'}
      aria-live="polite"
    >
      <div className="ico">
        {kind === 'loading' ? (
          <Spin indicator={<Icon spin />} />
        ) : (
          <Icon className={kind === 'processing' ? 'sf-spin' : undefined} />
        )}
      </div>
      <div className="t">{title}</div>
      {description ? <div className="d">{description}</div> : null}
      {action ? <div className="a">{action}</div> : null}
    </div>
  );
}
