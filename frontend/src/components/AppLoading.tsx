import { LoadingOutlined } from '@ant-design/icons';
import { Spin } from 'antd';

export function AppLoading({ text = '正在校验登录状态…' }: { text?: string }) {
  return (
    <div className="sf-app-loading" role="status" aria-live="polite">
      <div className="sf-app-loading-mark">SF</div>
      <div className="sf-app-loading-name">SellerFlow</div>
      <Spin indicator={<LoadingOutlined spin />} size="large" />
      <div className="sf-app-loading-text">{text}</div>
    </div>
  );
}

export function PageLoading() {
  return <div className="card card-body" role="status">正在加载页面…</div>;
}
