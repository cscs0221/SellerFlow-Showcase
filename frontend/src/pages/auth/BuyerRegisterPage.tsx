import { App as AntdApp, Button, Checkbox, Form, Input } from 'antd';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isMockMode } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import {
  describeAuthError,
  getFieldErrors,
  type AuthErrorState,
} from '../../auth/authErrors';
import {
  getConfirmPasswordError,
  getEmailError,
  getPasswordError,
  getUsernameError,
  type RegisterValues,
} from '../../auth/validation';
import { AuthAlert } from '../../components/AuthAlert';
import { AuthLayout } from '../../components/AuthLayout';
import { FieldLabel } from '../../components/FieldLabel';
import { usePageTitle } from '../../components/usePageTitle';

export function BuyerRegisterPage() {
  usePageTitle('注册买家账号 · SellerFlow');
  const { registerBuyer } = useAuth();
  const navigate = useNavigate();
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<RegisterValues>();
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<AuthErrorState | null>(null);

  const submit = async (values: RegisterValues) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setServerError(null);
    try {
      const email = values.email.trim();
      await registerBuyer({
        username: values.username.trim(),
        email,
        password: values.password,
        confirm_password: values.confirmPassword,
      });
      message.success('注册成功，请登录');
      navigate('/buyer/login', {
        replace: true,
        state: {
          registeredAccount: email,
          registrationSuccess: true,
        },
      });
    } catch (error) {
      setServerError(describeAuthError(error, 'register'));
      const fieldErrors = getFieldErrors(error, [
        'username',
        'email',
        'password',
        'confirm_password',
      ]);
      if (fieldErrors.username) {
        form.setFields([
          { name: 'username', errors: [fieldErrors.username] },
        ]);
      }
      if (fieldErrors.email) {
        form.setFields([{ name: 'email', errors: [fieldErrors.email] }]);
      }
      if (fieldErrors.password) {
        form.setFields([
          { name: 'password', errors: [fieldErrors.password] },
        ]);
      }
      if (fieldErrors.confirm_password) {
        form.setFields([
          {
            name: 'confirmPassword',
            errors: [fieldErrors.confirm_password],
          },
        ]);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      brand={{
        portalLabel: 'BUYER · 买家端',
        kicker: 'AI BUYING, MADE EASY',
        titleLines: ['注册后，', '先把方案配好。'],
        leadLines: ['保存配置、核对价格与库存；', '免费注册，直接下单。'],
        notes: ['配得准', '算得清', '买得省'],
        footLeft: isMockMode ? '演示环境 · Mock 数据' : '多店铺商城',
        footRight: '密码只保存哈希',
      }}
      tag="开放注册"
      panelLink={{ label: '已有账号，去登录 →', to: '/buyer/login' }}
      title="注册买家账号"
      subtitle="免费注册；注册成功不自动登录，请返回登录页。"
      registerVariant
    >
      <div className="auth2-err sf-auth-message">
        {serverError ? <AuthAlert {...serverError} /> : null}
      </div>

      <Form<RegisterValues>
        form={form}
        layout="vertical"
        requiredMark
        className="auth2-form"
        initialValues={{ agreement: true }}
        onFinish={(values) => void submit(values)}
        onValuesChange={() => setServerError(null)}
      >
        <Form.Item
          name="username"
          label={<FieldLabel>用户名</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getUsernameError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
          extra="3—20 个字符，仅支持字母、数字和下划线"
        >
          <Input
            size="large"
            autoComplete="username"
            placeholder="请输入用户名"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="email"
          label={<FieldLabel>邮箱</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getEmailError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
          extra="邮箱不区分大小写，注册后用于登录"
        >
          <Input
            size="large"
            autoComplete="email"
            placeholder="name@example.com"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="password"
          label={<FieldLabel>密码</FieldLabel>}
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                const error = getPasswordError(value);
                if (error) throw new Error(error);
              },
            },
          ]}
          extra="8—20 位，至少包含字母和数字，不允许空白字符"
        >
          <Input
            size="large"
            type="password"
            autoComplete="new-password"
            placeholder="请输入密码"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="confirmPassword"
          label={<FieldLabel>确认密码</FieldLabel>}
          dependencies={['password']}
          rules={[
            ({ getFieldValue }) => ({
              validator: async (_rule, value: unknown) => {
                const error = getConfirmPasswordError(
                  value,
                  getFieldValue('password'),
                );
                if (error) throw new Error(error);
              },
            }),
          ]}
          extra="必须与密码完全一致"
        >
          <Input
            size="large"
            type="password"
            autoComplete="new-password"
            placeholder="请再次输入密码"
            disabled={submitting}
          />
        </Form.Item>

        <Form.Item
          name="agreement"
          valuePropName="checked"
          className="sf-register-agreement"
          rules={[
            {
              validator: async (_rule, value: unknown) => {
                if (!value) throw new Error('请先确认模拟购物说明');
              },
            },
          ]}
        >
          <Checkbox disabled={submitting}>
            我已了解首版为模拟购物：下单、支付与履约均为演示，不会获得运营权限
          </Checkbox>
        </Form.Item>

        <Button
          type="primary"
          htmlType="submit"
          block
          loading={submitting}
          className="auth2-submit"
        >
          {submitting ? '注册中…' : '注册'}
        </Button>
      </Form>

      <div className="auth2-alt">
        已有买家账号？
        <Link className="link" to="/buyer/login">
          去登录
        </Link>
      </div>

      <details className="auth2-details">
        <summary>注册规则</summary>
        <div className="auth-note">
          <b>成功后：</b>
          创建买家账号 → 只授予买家权限 → 提示“注册成功，请登录” → 返回登录页，
          <b>不自动登录</b>。
          <br />
          <b>账号隔离：</b>
          买家注册不创建员工角色，也不会获得运营端权限；员工账号只能由店铺管理员创建。
          <br />
          <b>并发注册：</b>
          用户名或邮箱的唯一性由服务端唯一约束校验，重复提交不会创建第二个账号。
        </div>
      </details>
    </AuthLayout>
  );
}
