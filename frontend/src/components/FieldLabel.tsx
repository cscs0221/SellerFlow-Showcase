import type { ReactNode } from 'react';

export function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <span>
      {children}
      <span className="sf-required-mark" aria-hidden="true">
        *
      </span>
    </span>
  );
}
