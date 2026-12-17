/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" only in the macOS verification build (mac.ts build); enables scripted file dialogs. */
  readonly VITE_M3D_E2E?: string
  /** The PostHog project key for usage data. Without it, the app never asks and never sends. */
  readonly VITE_POSTHOG_KEY?: string
  /** The PostHog host usage data goes to, an https:// origin such as https://us.i.posthog.com. */
  readonly VITE_POSTHOG_HOST?: string
}
