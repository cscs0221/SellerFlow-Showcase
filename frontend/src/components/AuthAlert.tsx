import {
  CheckCircleOutlined,
  InfoCircleOutlined,
  LockOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import type { ReactNode } from 'react';

export type AuthAlertTone = 'bad' | 'warn' | 'info' | 'ok';

const ICONS = {
  bad: WarningOutlined,
  warn: LockOutlined,
  info: InfoCircleOutlined,
  ok: CheckCircleOutlined,
};

export function AuthAlert({
  tone,
  title,
  description,
}: {
  tone: AuthAlertTone;
  title: ReactNode;
  description?: ReactNode;
}) {
  const Icon = ICONS[tone];
  return (
    <div className={`alert ${tone} sf-auth-alert`} role="alert">
      <Icon />
      <div>
        <b>{title}</b>
        {description ? <div className="sf-auth-alert-desc">{description}</div> : null}
      </div>
    </div>
  );
}
