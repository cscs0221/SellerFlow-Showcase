import { isMockMode } from '../api/client';

export function MockBadge() {
  if (!isMockMode) return null;
  return (
    <span
      className="tag gray sf-mock-badge"
      title="当前为显式 Mock 模式，所有数据均为本地演示数据；真实接口失败时不会自动回退到 Mock"
    >
      演示数据 · Mock
    </span>
  );
}
