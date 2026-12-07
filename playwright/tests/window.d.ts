import type * as AiRouterModule from '../bundle-entry';

// The globals the fixture page (playwright/serve.ts) sets once its module
// script has imported the browser bundle.
declare global {
  interface Window {
    aiRouter?: typeof AiRouterModule;
    __aiRouterError?: string;
  }
}
