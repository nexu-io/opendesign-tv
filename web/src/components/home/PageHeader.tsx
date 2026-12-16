import type { ReactNode } from 'react';
import { Button, type ButtonProps } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiFolderOpenLine from 'open-design-ui/icons/folder-open-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import RiVipDiamondLine from 'open-design-ui/icons/vip-diamond-line';
import { ImportIcon } from '../common/TransferIcons';

interface PageHeaderProps {
  title: string;
  subtitle?: ReactNode;
  children?: ReactNode;
  className?: string;
  testId?: string;
  actionsTestId?: string;
}

export function PageHeader({ title, subtitle, children, className, testId, actionsTestId }: PageHeaderProps) {
  return (
    <header className={cn('otv-page-header', className)} data-testid={testId}>
      <div className="otv-page-header-copy">
        <h1 className="otv-page-title">{title}</h1>
        {subtitle && <div className="otv-page-subtitle">{subtitle}</div>}
      </div>
      {children && (
        <div className="otv-page-header-actions" data-testid={actionsTestId}>
          {children}
        </div>
      )}
    </header>
  );
}

const actionIcons = {
  refresh: RiRefreshLine,
  import: ImportIcon,
  create: RiAddLine,
  linkFolder: RiFolderOpenLine,
  membership: RiVipDiamondLine,
};

interface PageHeaderButtonProps extends Pick<ButtonProps, 'onClick' | 'loading' | 'disabled' | 'aria-description'> {
  kind: keyof typeof actionIcons;
  children: string;
}

export function PageHeaderButton({ kind, children, ...props }: PageHeaderButtonProps) {
  const Icon = actionIcons[kind];
  return (
    <Button
      {...props}
      type="button"
      variant={kind === 'create' ? 'primary' : 'secondary'}
      size="sm"
      className={kind === 'membership' ? 'otv-btn-gold' : undefined}
      icon={<Icon size={16} aria-hidden="true" />}
    >
      <span>{children}</span>
    </Button>
  );
}
