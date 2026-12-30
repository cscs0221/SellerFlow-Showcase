import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MockBadge } from './MockBadge';

export interface AuthBrandContent {
  portalLabel: string;
  variant?: 'employee-login';
  kicker?: string;
  titleLines: string[];
  leadLines: string[];
  notes: string[];
  footLeft: string;
  footRight?: string;
}

interface AuthLayoutProps {
  brand: AuthBrandContent;
  tag: string;
  panelLink?: { label: string; to: string };
  title: string;
  subtitle?: ReactNode;
  registerVariant?: boolean;
  children: ReactNode;
}

export function AuthLayout({
  brand,
  tag,
  panelLink,
  title,
  subtitle,
  registerVariant = false,
  children,
}: AuthLayoutProps) {
  return (
    <div className="auth-page">
      <main className="auth2">
        <div
          className={`auth2-card${registerVariant ? ' auth2-register' : ''}`}
        >
          <section className={`auth2-brand${brand.variant ? ` auth2-brand--${brand.variant}` : ''}`} aria-label="SellerFlow 品牌介绍">
            <div className="auth2-logo">
              <div className="mark">SF</div>
              <div>
                <b>SellerFlow</b>
                <span>{brand.portalLabel}</span>
              </div>
            </div>

            <div className="auth2-brand-main">
              {brand.kicker && <div className="auth2-kicker">{brand.kicker}</div>}
              <h2>
                {brand.titleLines.map((line, index) => (
                  <span key={line}>
                    {line}
                    {index < brand.titleLines.length - 1 ? <br /> : null}
                  </span>
                ))}
              </h2>
              <div className="lead">
                {brand.leadLines.map((line, index) => (
                  <span key={line}>
                    {line}
                    {index < brand.leadLines.length - 1 ? <br /> : null}
                  </span>
                ))}
              </div>

              <div className="auth2-note-line">
                {brand.notes.map((note) => (
                  <span key={note}>{note}</span>
                ))}
              </div>
            </div>

            <div className="auth2-brand-foot">
              <span>{brand.footLeft}</span>
              {brand.footRight && <span>{brand.footRight}</span>}
            </div>
          </section>

          <section className="auth2-panel">
            <div className="auth2-panel-inner">
              <div className="auth2-panel-head">
                <div className="row gap8 wrap">
                  <span className="tag brand">{tag}</span>
                  <MockBadge />
                </div>
                {panelLink ? (
                  <Link className="link sf-auth-panel-link" to={panelLink.to}>
                    {panelLink.label}
                  </Link>
                ) : null}
              </div>

              <h1>{title}</h1>
              {subtitle && <div className="auth2-sub">{subtitle}</div>}
              {children}
            </div>
          </section>
        </div>

        <div className="auth2-footnote">
          账号、固定角色与店铺范围均由服务端认证上下文校验，页面不提供身份切换。
        </div>
      </main>
    </div>
  );
}
