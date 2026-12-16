import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import RiCloseLine from 'open-design-ui/icons/close-line';

type ModalCloseButtonProps = Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'type'> & {
  'aria-label': string;
};

// Forward the ref and event props when used as the render target of Dialog.Close.
export const ModalCloseButton = forwardRef<HTMLButtonElement, ModalCloseButtonProps>(
  function ModalCloseButton({ className, ...props }, ref) {
    return (
      <Button
        {...props}
        ref={ref}
        type="button"
        variant="ghost"
        size="sm"
        className={cn('otv-modal-close', className)}
        icon={<RiCloseLine size={16} aria-hidden="true" />}
      />
    );
  },
);
