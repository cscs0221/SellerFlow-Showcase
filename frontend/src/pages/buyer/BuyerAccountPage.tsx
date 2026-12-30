import { LogoutOutlined } from '@ant-design/icons';
import { App as AntdApp, Button } from 'antd';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { LOGOUT_FAILED_MESSAGE } from '../../auth/authErrors';
import { getBuyerPageMeta } from '../../config/nav';
import { PageContainer } from '../../components/PageContainer';

export function BuyerAccountPage() {
  const { buyer, logoutBuyer } = useAuth();
  const navigate = useNavigate();
  const { message } = AntdApp.useApp();
  const [loggingOut, setLoggingOut] = useState(false);
  const meta = getBuyerPageMeta('/buyer/account');

  if (!buyer) return null;
  const profile = buyer.profile;

  const logout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutBuyer();
      message.success('已安全退出登录');
      navigate('/buyer/login', { replace: true });
    } catch {
      message.error(LOGOUT_FAILED_MESSAGE);
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <PageContainer
      title={meta?.title ?? '账号信息'}
    >
      <section className="card sf-account-grid">
        <div className="card-head row-between gap8 wrap">
          <b>买家账号</b>
          <Button danger icon={<LogoutOutlined />} loading={loggingOut} onClick={() => void logout()}>
            {loggingOut ? '正在退出…' : '退出登录'}
          </Button>
        </div>
        <div className="card-body">
          <div className="sf-profile-head">
            <div className="avatar lg">{profile.display_name?.charAt(0) || '买'}</div>
            <div className="sf-profile-name">{profile.display_name || profile.username}</div>
          </div>
          <div className="meta-list mt16">
            <div className="meta-item"><span className="k">用户名</span><span className="v">{profile.username}</span></div>
            <div className="meta-item"><span className="k">邮箱</span><span className="v">{profile.email || '—'}</span></div>
            <div className="meta-item"><span className="k">账号状态</span><span className="v"><span className="tag ok">启用</span></span></div>
          </div>
        </div>
      </section>
    </PageContainer>
  );
}
