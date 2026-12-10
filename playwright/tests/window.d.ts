import type * as RouterModule from '../bundle-entry';

// The globals the fixture page (playwright/serve.ts) sets once its module
// script has imported the browser bundle.
declare global {
  interface Window {
    createRouter?: typeof RouterModule;
    __routerError?: string;
    /** What the stub `LanguageModel` of `prompt-api-states.pwtest.ts` was asked. */
    __promptApiAsked?: { availability: number; create: number };
  }
}
