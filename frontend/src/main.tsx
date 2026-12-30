import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import './styles/prototype-app.css';
import './styles/prototype-pages.css';
import './styles/custom.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('未找到 #root 挂载节点');
}

createRoot(rootElement).render(
  <ConfigProvider
    locale={zhCN}
    button={{ autoInsertSpace: false }}
    theme={{
      token: {
        colorPrimary: '#12736B',
        colorInfo: '#1B5FBF',
        colorSuccess: '#0F7B4F',
        colorWarning: '#A85A08',
        colorError: '#B42318',
        colorText: '#1D2939',
        colorTextSecondary: '#667085',
        colorBorder: '#E4E7EC',
        borderRadius: 8,
        controlHeight: 36,
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
      },
      components: {
        Button: {
          borderRadius: 6,
          controlHeight: 36,
        },
        Input: {
          borderRadius: 6,
          controlHeight: 36,
        },
        Form: {
          labelFontSize: 12.5,
          itemMarginBottom: 15,
        },
      },
    }}
  >
    <AntdApp>
      {import.meta.env.MODE === 'showcase' && (
        <div role="note" style={{ background: '#e1f5ee', color: '#125349', padding: '5px 12px', textAlign: 'center', fontSize: 13 }}>
          本地演示 · 使用商品目录和关键词检索，未调用大模型 · 仅限模拟交易
        </div>
      )}
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </AntdApp>
  </ConfigProvider>,
);
