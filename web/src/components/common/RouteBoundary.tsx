import React, { Component, Fragment, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, Loader2, RefreshCw, X } from 'lucide-react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useAppStore } from '../../store/useAppStore';
import {
  allocateLazyBoundaryEpoch,
  isChunkLoadError,
  LazyBoundaryEpochContext,
  resetFailedLazyModuleForError,
  resetFailedLazyModules,
} from '../../utils/lazyWithRetry';

import { tx } from '@/i18n/runtime';
export type BoundaryVariant = 'page' | 'panel' | 'modal';

export interface RouteLoadingFallbackProps {
  variant?: BoundaryVariant;
  label?: string;
}

export function RouteLoadingFallback({ variant = 'page', label }: RouteLoadingFallbackProps) {
  const locale = useAppStore((s) => s.locale);
  const text = label ?? (tx('正在加载模块…', 'Loading module…'));

  if (variant === 'modal') {
    return (
      <div className="otv-modal-backdrop" role="status" aria-busy="true" data-testid="modal-loading">
        <div className="otv-route-loading-pill">
          <Loader2 size={16} className="otv-spin" />
          <span>{text}</span>
        </div>
      </div>
    );
  }

  if (variant === 'panel') {
    return (
      <aside className="otv-route-panel-loading" role="status" aria-busy="true" data-testid="panel-loading">
        <Loader2 size={16} className="otv-spin" />
        <span className="otv-muted" style={{ fontSize: 12 }}>
          {text}
        </span>
      </aside>
    );
  }

  return (
    <div className="otv-route-loading" role="status" aria-busy="true" data-testid="route-loading">
      <Loader2 size={18} className="otv-spin" />
      <span className="otv-muted" style={{ fontSize: 13 }}>
        {text}
      </span>
    </div>
  );
}

interface RouteErrorBoundaryProps {
  children: ReactNode;
  variant?: BoundaryVariant;
  resetKey?: string;
  onGoHome?: () => void;
  onClose?: () => void;
}

interface RouteErrorBoundaryState {
  error: Error | null;
  prevResetKey: string | undefined;
  retryNonce: number;
  boundaryEpoch: number;
}

export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  constructor(props: RouteErrorBoundaryProps) {
    super(props);
    this.state = {
      error: null,
      prevResetKey: props.resetKey,
      retryNonce: 0,
      boundaryEpoch: allocateLazyBoundaryEpoch(),
    };
  }

  static getDerivedStateFromProps(
    props: RouteErrorBoundaryProps,
    state: RouteErrorBoundaryState,
  ): Partial<RouteErrorBoundaryState> | null {
    if (props.resetKey !== state.prevResetKey) {
      return {
        prevResetKey: props.resetKey,
        error: null,
        boundaryEpoch: allocateLazyBoundaryEpoch(),
      };
    }
    return null;
  }

  static getDerivedStateFromError(error: Error): Partial<RouteErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    resetFailedLazyModuleForError(error);
    console.error('[OpenTV RouteErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps, prevState: RouteErrorBoundaryState): void {
    if (prevState.error && prevProps.resetKey !== this.props.resetKey) {
      resetFailedLazyModuleForError(prevState.error);
    }
  }

  private handleRetry = () => {
    resetFailedLazyModules();
    this.setState((prev) => ({
      error: null,
      retryNonce: prev.retryNonce + 1,
      boundaryEpoch: allocateLazyBoundaryEpoch(),
    }));
  };

  private handleReload = () => {
    window.location.reload();
  };

  private handleClose = () => {
    resetFailedLazyModuleForError(this.state.error);
    this.setState({
      error: null,
      boundaryEpoch: allocateLazyBoundaryEpoch(),
    });
    this.props.onClose?.();
  };

  private handleGoHome = () => {
    resetFailedLazyModuleForError(this.state.error);
    this.setState({
      error: null,
      boundaryEpoch: allocateLazyBoundaryEpoch(),
    });
    if (this.props.onGoHome) {
      this.props.onGoHome();
    } else {
      window.location.assign('/');
    }
  };

  render(): ReactNode {
    const { error, retryNonce, boundaryEpoch } = this.state;
    if (!error) {
      return (
        <LazyBoundaryEpochContext.Provider value={boundaryEpoch}>
          <Fragment key={retryNonce}>{this.props.children}</Fragment>
        </LazyBoundaryEpochContext.Provider>
      );
    }

    const { variant = 'page', onClose } = this.props;
    const isZh = useAppStore.getState().locale === 'zh-CN';
    const chunkError = isChunkLoadError(error);

    const card = (
      <div
        className="otv-card otv-card-pad otv-route-error-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="otv-form-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <AlertTriangle size={18} style={{ color: 'var(--otv-warning)', flexShrink: 0 }} />
            <strong style={{ fontSize: 15 }}>
              {chunkError
                ? tx('页面模块加载失败', 'Failed to load page module')
                : tx('页面渲染出现异常', 'Something went wrong rendering this view')}
            </strong>
          </div>
          {onClose && (
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              onClick={this.handleClose}
              aria-label={tx('关闭', 'Close')}
              icon={<X size={15} aria-hidden="true" />}
            />
          )}
        </div>
        <p className="otv-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {chunkError
            ? tx('可能是前端资源已更新或网络连接中断，可先点击重试，或刷新页面获取最新资源。', 'A lazy-loaded bundle could not be fetched. Try retrying or reload the page to fetch the latest assets.')
            : error.message || (tx('发生了未预期的界面错误。', 'An unexpected rendering error occurred.'))}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="primary"
            size="lg"
            onClick={this.handleRetry}
            data-testid="route-error-retry"
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{tx('重试', 'Retry')}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            onClick={this.handleReload}
            data-testid="route-error-reload"
          >
            <span>{tx('刷新页面', 'Reload Page')}</span>
          </Button>
          {onClose ? (
            <Button type="button" variant="ghost" size="lg" onClick={this.handleClose}>
              <span>{tx('关闭', 'Close')}</span>
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="lg" onClick={this.handleGoHome}>
              <Home size={13} aria-hidden="true" />
              <span>{tx('返回首页', 'Back to Home')}</span>
            </Button>
          )}
        </div>
      </div>
    );

    if (variant === 'modal') {
      return (
        <div
          className="otv-modal-backdrop"
          role="alert"
          onClick={onClose ? this.handleClose : undefined}
          data-testid="route-error-boundary"
        >
          {card}
        </div>
      );
    }

    return (
      <div className="otv-route-error" role="alert" data-testid="route-error-boundary">
        {card}
      </div>
    );
  }
}

export function LazyBoundary({
  children,
  variant = 'page',
  resetKey,
  label,
  onGoHome,
  onClose,
}: {
  children: ReactNode;
  variant?: BoundaryVariant;
  resetKey?: string;
  label?: string;
  onGoHome?: () => void;
  onClose?: () => void;
}) {
  return (
    <RouteErrorBoundary
      variant={variant}
      resetKey={resetKey}
      onGoHome={onGoHome}
      onClose={onClose}
    >
      <Suspense fallback={<RouteLoadingFallback variant={variant} label={label} />}>
        {children}
      </Suspense>
    </RouteErrorBoundary>
  );
}
