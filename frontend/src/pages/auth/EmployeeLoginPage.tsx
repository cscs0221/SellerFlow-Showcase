import { App as AntdApp, Button, Checkbox, Form, Input } from 'antd';
import { useRef, useState } from 'react';
import {
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { isMockMode } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import {
  describeAuthError,
  getFieldErrors,
  type AuthErrorState,
} from '../../auth/authErrors';
import { readRememberedAccount, saveRememberedAccount } from '../../auth/remember';
import { safeOpsReturnTo } from '../../auth/permissions';
import {
  consumeEmployeePasswordChanged,
  consumeSessionExpired,
} from '../../auth/notices';
import {
  getLoginAccountError,
  getLoginPasswordError,
  type LoginValues,
} from '../../auth/validation';
import { AuthAlert } from '../../components/AuthAlert';
import { AuthLayout } from '../../components/AuthLayout';
import { FieldLabel } from '../../components/FieldLabel';
import { usePageTitle } from '../../components/usePageTitle';

const DEMO_PASSWORD = 'Ops2026abc';
const DEMO_ACCOUNTS = [
  {
    account: 'zhang.qi@sellerflow.com',
    name: '张琦',
    label: '运营（US / DE 店）',
  },
  {
    account: 'wang.min@sellerflow.com',
    name: '王敏',
    label: '店铺管理员（US 店）',
  },
  {
    account: 'chen.ke@sellerflow.com',
    name: '陈可',
    label: '运营 · 首次登录需改密',
  },
];

interface EmployeeLoginLocationState {
  from?: string;
  passwordChanged?: boolean;
}

export function EmployeeLoginPage() {
  usePageTitle('登录员工账号 · SellerFlow 运营端');
  const { loginEmployee } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { message } = AntdApp.useApp();
  const state = (location.state ?? null) as EmployeeLoginLocationState | null;
  const [form] = Form.useForm<LoginValues>();
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingDemo, setPendingDemo] = useState<string | null>(null);
  const [serverError, setServerError] = useState<AuthErrorState | null>(null);
  const [notice, setNotice] = useState<AuthErrorState | null>(() => {
    const passwordChanged = consumeEmployeePasswordChanged();
    const sessionExpiredNotice = consumeSessionExpired('employee');
    if (state?.passwordChanged || passwordChanged) {
      return {
        tone: 'ok',
        title: '密码已修改',
        description: '旧会话已失效，请使用新密码重新登录。',
      };
    }
    if (searchParams.get('reason') === 'expired' || sessionExpiredNotice) {
      return {
        tone: 'warn',
        title: '登录已过期',
        description: '请重新输入员工账号和密码继续。',
      };
    }
    return null;
  });
  const [remember, setRemember] = useState(() => {
    return Boolean(readRememberedAccount('employee'));
  });

  const initialAccount =
    readRememberedAccount('employee') ||
    (isMockMode ? DEMO_ACCOUNTS[0].account : '');
  const isDemoAccount = DEMO_ACCOUNTS.some(
    (item) => item.account === initialAccount,
  );
  const shouldPrefillDemoPassword =
    isMockMode && isDemoAccount && !state?.passwordChanged;

  const loginWithValues = async (
    values: LoginValues,
    demoAccount: string | null = null,
  ) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setPendingDemo(demoAccount);
    setServerError(null);
    const account = values.account.trim();
    try {
      const profile = await loginEmployee({
        account,
        password: values.password,
      });
      saveRememberedAccount('employee', account, remember);

      if (profile.must_change_password) {
        message.info('首次登录，请先修改初始密码');
        navigate('/ops/change-password', { replace: true });
        return;
      }

      const returnTo = safeOpsReturnTo(profile.role, state?.from);
      message.success('登录成功，请选择店铺');
      navigate('/ops/stores', {
        replace: true,
        state: returnTo ? { returnTo } : undefined,
      });
    } catch (error) {
      setServerError(describeAuthError(error, 'employeeLogin'));
      const fieldErrors = getFieldErrors(error, ['account', 'password']);
      if (fieldErrors.account) {
        form.setFields([{ name: 'account', errors: [fieldErrors.account] }]);
      }
      if (fieldErrors.password) {
        form.setFields([{ name: 'password', errors: [fieldErrors.password] }]);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
      setPendingDemo(null);
    }
  };

  const handleDemoLogin = (account: string) => {
    if (submittingRef.current) return;
    form.setFieldsValue({ account, password: DEMO_PASSWORD });
    void loginWithValues(
      { account, password: DEMO_PASSWORD },
      account,
    );
  };

  return (
    <AuthLayout
      brand={{
        portalLabel: 'OPS · 运营端',
        variant: 'employee-login',
        titleLines: ['跨境店铺运营', '与客户服务'],
        leadLines: [
          '集中处理库存、采购、物流和售后。',
          '由 AI 辅助识别缺货和经营异常。',
        ],
        notes: ['按授权访问店铺', '敏感操作需确认'],
        footLeft: isMockMode ? '演示环境 · Mock 数据' : '员工账号由店铺管理员创建',
      }}
      tag="员工账号"
      panelLink={{ label: '我是买家 →', to: '/buyer/login' }}
      title="登录员工账号"
    >
      <div className="auth2-err sf-auth-message">
        {serverError ? (
          <AuthAlert {...serverError} />
        ) : notice ? (
          <AuthAlert {...notice} />
        ) : null}
      </div>

      <Form<LoginValues>
        form={form}
        layout="vertical"
        requiredMark
        className="auth2-form"
        initialValues={{
          account: initialAccount,
          password: shouldPrefillDemoPassword ? DEMO_PASSWORD : '',
        }}
        onFinish={(values) => void loginWithValues(values)}
        onValuesChange={() => {
          setServerError(null);
          if (notice?.tone === 'ok') setNotice(null);
        }}
      >
        <Form.Item
          name="account"
          label={<FieldLabel>员工邮箱或用户名</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getLoginAccountError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
          extra="由店铺管理员创建，不开放注册"
        >
          <Input
            size="large"
            autoComplete="username"
            placeholder="请输入员工邮箱或用户名"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="password"
          label={<FieldLabel>密码</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getLoginPasswordError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
          extra="8—20 位，含字母和数字；首版不支持 SSO 与邮箱找回"
        >
          <Input
            size="large"
            type="password"
            autoComplete="current-password"
            placeholder="请输入密码"
            disabled={submitting}
          />
        </Form.Item>

        <div className="auth2-options">
          <Checkbox
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
            disabled={submitting}
          >
            记住员工邮箱
          </Checkbox>
          <span>失败限制由服务端执行</span>
        </div>

        <Button
          type="primary"
          htmlType="submit"
          block
          loading={submitting && !pendingDemo}
          className="auth2-submit"
        >
          {submitting && !pendingDemo ? '登录中…' : '登录'}
        </Button>
      </Form>

      {isMockMode ? (
        <div className="auth2-demo-list">
          {DEMO_ACCOUNTS.map((item) => (
            <div className="auth2-demo" key={item.account}>
              <div>
                <div className="who">
                  {item.name} · {item.label}
                </div>
                <div className="cred">
                  {item.account} / {DEMO_PASSWORD}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleDemoLogin(item.account)}
                disabled={submitting}
              >
                {pendingDemo === item.account ? '登录中…' : '以此账号登录'}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="auth2-alt">
        没有员工账号？请联系店铺管理员创建，运营端不开放注册。
      </div>

    </AuthLayout>
  );
}
