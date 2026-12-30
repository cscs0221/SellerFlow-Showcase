import { App as AntdApp, Button, Form, Input } from 'antd';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isMockMode } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import {
  describeAuthError,
  LOGOUT_FAILED_MESSAGE,
  type AuthErrorState,
} from '../../auth/authErrors';
import {
  getConfirmPasswordError,
  getLoginPasswordError,
  getPasswordError,
} from '../../auth/validation';
import { markEmployeePasswordChanged } from '../../auth/notices';
import { AuthAlert } from '../../components/AuthAlert';
import { AuthLayout } from '../../components/AuthLayout';
import { FieldLabel } from '../../components/FieldLabel';
import { usePageTitle } from '../../components/usePageTitle';

interface ChangePasswordValues {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export function ChangePasswordPage() {
  usePageTitle('设置新密码 · SellerFlow 运营端');
  const { employee, changeEmployeePassword, logoutEmployee } = useAuth();
  const navigate = useNavigate();
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<ChangePasswordValues>();
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [serverError, setServerError] = useState<AuthErrorState | null>(null);

  const isFirstLogin = employee?.profile.must_change_password === true;
  const displayName =
    employee?.profile.display_name || employee?.profile.username || '员工';

  const submit = async (values: ChangePasswordValues) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setServerError(null);
    try {
      await changeEmployeePassword(
        values.oldPassword,
        values.newPassword,
      );
      markEmployeePasswordChanged();
      message.success('密码已修改，请使用新密码重新登录');
      navigate('/ops/login', {
        replace: true,
        state: { passwordChanged: true },
      });
    } catch (error) {
      setServerError(describeAuthError(error, 'changePassword'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const logout = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setLoggingOut(true);
    try {
      await logoutEmployee();
      message.success('已退出登录');
      navigate('/ops/login', { replace: true });
    } catch {
      message.error(LOGOUT_FAILED_MESSAGE);
    } finally {
      submittingRef.current = false;
      setLoggingOut(false);
    }
  };

  return (
    <AuthLayout
      brand={{
        portalLabel: 'OPS · 运营端',
        kicker: 'ACCOUNT SECURITY',
        titleLines: ['先更新密码，', '再进入工作台。'],
        leadLines: [
          '员工初始密码只用于首次登录。',
          '修改成功后旧会话失效，需要用新密码重新登录。',
        ],
        notes: ['8—20 位', '字母 + 数字', '修改后重新登录'],
        footLeft: isMockMode ? '演示环境 · Mock 数据' : '员工账号安全',
        footRight: '密码不出现在日志与响应中',
      }}
      tag="员工账号 · 安全"
      title={isFirstLogin ? '首次登录，请修改密码' : '修改员工账号密码'}
      subtitle={
        isFirstLogin
          ? `${displayName}，临时密码只能用于首次登录。完成修改前不能进入工作台。`
          : `${displayName}，修改成功后需要重新登录。`
      }
    >
      <div className="auth2-err sf-auth-message">
        {serverError ? (
          <AuthAlert {...serverError} />
        ) : isFirstLogin ? (
          <AuthAlert
            tone="warn"
            title="首次登录必须修改初始密码"
            description="初始密码不能继续使用；修改成功后，当前会话将被服务端注销。"
          />
        ) : null}
      </div>

      <Form<ChangePasswordValues>
        form={form}
        layout="vertical"
        requiredMark
        className="auth2-form"
        onFinish={(values) => void submit(values)}
        onValuesChange={() => setServerError(null)}
      >
        <Form.Item
          name="oldPassword"
          label={<FieldLabel>{isFirstLogin ? '当前临时密码' : '当前密码'}</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getLoginPasswordError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
        >
          <Input
            size="large"
            type="password"
            autoComplete="current-password"
            placeholder="请输入当前使用的密码"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="newPassword"
          label={<FieldLabel>新密码</FieldLabel>}
          dependencies={['oldPassword']}
          rules={[
            ({ getFieldValue }) => ({
              validator: async (_rule, value: unknown) => {
                const error = getPasswordError(value);
                if (error) throw new Error(error);
                if (value === getFieldValue('oldPassword')) {
                  throw new Error('新密码不能与当前密码相同');
                }
              },
            }),
          ]}
          extra="8—20 位，至少包含字母和数字，不允许空白字符"
        >
          <Input
            size="large"
            type="password"
            autoComplete="new-password"
            placeholder="请输入新密码"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="confirmPassword"
          label={<FieldLabel>确认新密码</FieldLabel>}
          dependencies={['newPassword']}
          rules={[
            ({ getFieldValue }) => ({
              validator: async (_rule, value: unknown) => {
                const error = getConfirmPasswordError(
                  value,
                  getFieldValue('newPassword'),
                );
                if (error) throw new Error(error);
              },
            }),
          ]}
        >
          <Input
            size="large"
            type="password"
            autoComplete="new-password"
            placeholder="请再次输入新密码"
            disabled={submitting}
          />
        </Form.Item>

        <Button
          type="primary"
          htmlType="submit"
          block
          loading={submitting}
          disabled={loggingOut}
          className="auth2-submit"
        >
          {submitting ? '修改中…' : '确认修改'}
        </Button>
      </Form>

      <div className="auth2-alt">
        <button
          type="button"
          className="link sf-text-button"
          onClick={() => void logout()}
          disabled={submitting || loggingOut}
        >
          {loggingOut ? '正在退出…' : '退出登录'}
        </button>
      </div>

      <div className="auth-note sf-change-password-note">
        修改成功后旧会话失效，所有设备需使用新密码重新登录。角色与店铺授权不会因修改密码而改变。
      </div>
    </AuthLayout>
  );
}
