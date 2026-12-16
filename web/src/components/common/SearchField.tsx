import type { ReactNode } from 'react';
import { cn } from 'open-design-ui/cn';
import RiSearchLine from 'open-design-ui/icons/search-line';

interface SearchFieldProps {
  children: ReactNode;
  className?: string;
  as?: 'div' | 'label';
}

// Leave the input and its actions to the caller so comboboxes and shortcuts keep their behavior.
export function SearchField({ children, className, as: Wrapper = 'div' }: SearchFieldProps) {
  return (
    <Wrapper className={cn('otv-search-wrap', className)}>
      <RiSearchLine size={14} className="otv-subtle" aria-hidden="true" />
      {children}
    </Wrapper>
  );
}
