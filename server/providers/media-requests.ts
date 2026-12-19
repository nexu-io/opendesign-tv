import type { BeforeVideoDispatch, VideoQueueStateEvent, VideoReceipt } from './opendesign.ts';

export interface ImageGenerationRequest {
  beforeDispatch?: () => Promise<void>;
  requiredProviderId?: string;
  model?: string;
  providerId?: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  background?: 'auto' | 'opaque' | 'transparent';
  outscale?: number;
  mode?: string;
  referenceImages?: Array<string | Buffer>;
  consistencyImagePaths?: string[];
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  idempotencyKey?: string;
  onProgress?: (status: string) => void | Promise<void>;
  onProgressUpdate?: (progress: number, message?: string) => void;
  signal?: AbortSignal;
}

export interface VideoGenerationRequest {
  beforeDispatch?: BeforeVideoDispatch;
  onDispatchRejected?: () => void;
  onTerminalError?: (error: unknown) => void;
  onQueueState?: (state: VideoQueueStateEvent) => Promise<void> | void;
  requiredProviderId?: string;
  onReceipt?: (receipt: VideoReceipt) => Promise<void>;
  model?: string;
  mode?: string;
  nodeMode?: string;
  providerId?: string;
  prompt: string;
  image?: string | Buffer;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  video?: string | Buffer;
  audio?: string | Buffer;
  duration?: number;
  resolution?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  idempotencyKey?: string;
  queueTicket?: number;
  queueMaxConcurrency?: number;
  queueAbortSignal?: AbortSignal;
  onQueueEntered?: () => void;
  onProgress?: (status: string) => void | Promise<void>;
  onProgressUpdate?: (progress: number, message?: string) => void;
  signal?: AbortSignal;
}

export interface AudioGenerationRequest {
  beforeDispatch?: () => Promise<void>;
  requiredProviderId?: string;
  model?: string;
  providerId?: string;
  prompt: string;
  voice?: string;
  mode?: string;
  audioTrackKind?: 'voiceover' | 'bgm' | 'sfx';
  duration?: number;
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  idempotencyKey?: string;
  onProgress?: (status: string) => void | Promise<void>;
  signal?: AbortSignal;
}
