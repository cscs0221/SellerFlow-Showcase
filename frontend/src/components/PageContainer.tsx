import type { ReactNode } from 'react';
import { usePageTitle } from './usePageTitle';

export function PageContainer({
  title,
  description,
  actions,
  navigation,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  navigation?: ReactNode;
  children: ReactNode;
}) {
  usePageTitle(`${title} · SellerFlow`);
  return (
    <div className="sf-page-container">
      <header className="page-head">
        <div>
          <h1 className="page-title">{title}</h1>
          {description ? <div className="page-desc">{description}</div> : null}
        </div>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </header>
      {navigation}
      {children}
    </div>
  );
}
