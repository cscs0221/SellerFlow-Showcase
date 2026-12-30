import {
  App as AntdApp,
  Button,
  Checkbox,
  Form,
  Input,
} from 'antd';
import { useRef, useState } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import {
  describeAuthError,
  getFieldErrors,
  type AuthErrorState,
} from '../../auth/authErrors';
import { readRememberedAccount, saveRememberedAccount } from '../../auth/remember';
import { consumeSessionExpired } from '../../auth/notices';
import { safeBuyerReturnTo } from '../../auth/permissions';
import {
  getLoginAccountError,
  getLoginPasswordError,
  type LoginValues,
} from '../../auth/validation';
import { AuthAlert } from '../../components/AuthAlert';
import { AuthLayout } from '../../components/AuthLayout';
import { FieldLabel } from '../../components/FieldLabel';
import { usePageTitle } from '../../components/usePageTitle';
import { isMockMode } from '../../api/client';

const DEMO_ACCOUNT = 'lin.xiao@example.com';
const DEMO_PASSWORD = 'Seller2026';

interface BuyerLoginLocationState {
  from?: string;
  registeredAccount?: string;
  registrationSuccess?: boolean;
}

export function BuyerLoginPage() {
  usePageTitle('登录买家账号 · SellerFlow');
  const { loginBuyer } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { message } = AntdApp.useApp();
  const state = (location.state ?? null) as BuyerLoginLocationState | null;
  const [form] = Form.useForm<LoginValues>();
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<AuthErrorState | null>(null);
  const [notice, setNotice] = useState<AuthErrorState | null>(() => {
    const sessionExpiredNotice = consumeSessionExpired('buyer');
    if (state?.registrationSuccess) {
      return {
        tone: 'ok',
        title: '注册成功，请登录',
        description: '买家账号已创建，不会自动登录。',
      };
    }
    if (searchParams.get('reason') === 'expired' || sessionExpiredNotice) {
      return {
        tone: 'warn',
        title: '登录已过期',
        description: '请重新输入账号和密码继续。',
      };
    }
    return null;
  });
  const [remember, setRemember] = useState(() => {
    return Boolean(readRememberedAccount('buyer') || state?.registeredAccount);
  });

  const initialAccount =
    state?.registeredAccount ||
    readRememberedAccount('buyer') ||
    (isMockMode ? DEMO_ACCOUNT : '');
  const shouldPrefillDemoPassword =
    isMockMode && initialAccount === DEMO_ACCOUNT && !state?.registeredAccount;

  const submit = async (values: LoginValues) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setServerError(null);
    const account = values.account.trim();
    try {
      await loginBuyer({ account, password: values.password });
      saveRememberedAccount('buyer', account, remember);
      message.success('登录成功');
      navigate(safeBuyerReturnTo(state?.from), { replace: true });
    } catch (error) {
      const nextError = describeAuthError(error, 'buyerLogin');
      setServerError(nextError);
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
    }
  };

  const fillDemo = () => {
    form.setFieldsValue({ account: DEMO_ACCOUNT, password: DEMO_PASSWORD });
    setServerError(null);
  };

  return (
    <AuthLayout
      brand={{
        portalLabel: 'BUYER · 买家端',
        kicker: 'AI BUYING, MADE EASY',
        titleLines: ['说出需求，', 'AI 帮你配好整套方案。'],
        leadLines: [
          '说清用途、安装位置和预算，',
          'AI 帮你配方案、核库存、算价格；免费注册后直接下单。',
        ],
        notes: ['配得准', '算得清', '买得省'],
        footLeft: isMockMode ? '演示环境 · Mock 数据' : '多店铺商城',
        footRight: '不收集真实支付信息',
      }}
      tag="买家账号"
      panelLink={{ label: '我是员工 →', to: '/ops/login' }}
      title="登录买家账号"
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
        onFinish={(values) => void submit(values)}
        onValuesChange={() => {
          setServerError(null);
          if (notice?.tone === 'ok') setNotice(null);
        }}
      >
        <Form.Item
          name="account"
          label={<FieldLabel>用户名或邮箱</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getLoginAccountError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
          extra="3—20 位用户名，或注册时使用的邮箱"
        >
          <Input
            size="large"
            autoComplete="username"
            placeholder="请输入用户名或邮箱"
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
          extra="8—20 位，含字母和数字"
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
            记住用户名
          </Checkbox>
          <span>忘记密码：首版暂不支持找回</span>
        </div>

        <Button
          type="primary"
          htmlType="submit"
          block
          loading={submitting}
          className="auth2-submit"
        >
          {submitting ? '登录中…' : '登录'}
        </Button>
      </Form>

      {isMockMode ? (
        <div className="auth2-demo-list">
          <div className="auth2-demo">
            <div>
              <div className="who">林晓 · 买家账号</div>
              <div className="cred">
                {DEMO_ACCOUNT} / {DEMO_PASSWORD}
              </div>
            </div>
            <button type="button" onClick={fillDemo} disabled={submitting}>
              一键填入
            </button>
          </div>
        </div>
      ) : null}

      <div className="auth2-alt">
        还没有买家账号？
        <Link className="link" to="/buyer/register">
          注册买家账号
        </Link>
      </div>

    </AuthLayout>
  );
}
