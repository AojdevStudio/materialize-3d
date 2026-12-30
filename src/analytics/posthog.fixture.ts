import { expect, test as base, type Page } from '@playwright/test'
import { gunzipSync } from 'node:zlib'
import { ALLOWED_PROPERTIES } from './fields'

/**
 * The Playwright side of the usage data checks, for the phone's and the desktop's production builds. The real
 * posthog-js runs in the page. Only the network is caught.
 */

/** One event the page sent to PostHog, as the request carried it. */
export type Sent = { uuid: string; event: string; timestamp: string; properties: Record<string, unknown> }
/** A request's body: the project key, the events, and when they were sent. */
type Body = { api_key: string; batch: Sent[]; sent_at: string }

/**
 * Every test answers each request to the PostHog host in the page, at the network layer, so nothing leaves this
 * machine. `posthog.requests` counts those requests, `posthog.bodies` keeps what each carried, and `posthog.events`
 * lists their events. Each answer has `posthog.status`, 200 unless a test sets it.
 */
export const test = base.extend<{ posthog: { requests: number; bodies: Body[]; events: Sent[]; status: number } }>({
  posthog: [
    async ({ page }, use) => {
      const posthog = { requests: 0, bodies: [] as Body[], events: [] as Sent[], status: 200 }
      await page.route('https://us.i.posthog.com/**', async (route) => {
        posthog.requests += 1
        const body = route.request().postDataBuffer()
        if (body !== null) {
          // posthog-js gzips the body when the browser can, and says so nowhere but in the bytes.
          const gzip = body[0] === 0x1f && body[1] === 0x8b
          const parsed: Body = JSON.parse((gzip ? gunzipSync(body) : body).toString())
          posthog.bodies.push(parsed)
          posthog.events.push(...parsed.batch)
          // Two requests sent together can land in either order. An event's uuid (v7) counts up as posthog-js makes it.
          posthog.events.sort((a, b) => (a.uuid < b.uuid ? -1 : 1))
        }
        await route.fulfill({ status: posthog.status, contentType: 'application/json', body: '{"status":1}' })
      })
      await use(posthog)
    },
    { auto: true },
  ],
})

/**
 * posthog-js drops every event from a browser that says a script drives it, as the apps' web views never do. A test that
 * expects events, or proves there are none, runs with `navigator.webdriver` false and a user agent of the real app's.
 */
export const asTheApp = (page: Page) => page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }))

/** Lets any request the page started land before the test counts. */
export const settle = (page: Page) => page.waitForTimeout(1_500)

/** Each request holds one event, and each event only the allowed fields, stamped for `site`. */
export function expectOnlyAllowed(posthog: { bodies: Body[]; events: Sent[] }, site: 'ios' | 'desktop') {
  for (const body of posthog.bodies) {
    expect(Object.keys(body).sort()).toEqual(['api_key', 'batch', 'sent_at'])
    expect(body.batch).toHaveLength(1)
  }
  for (const one of posthog.events) {
    expect(Object.keys(one).sort()).toEqual(['event', 'properties', 'timestamp', 'uuid'])
    expect(Object.keys(one.properties).filter((key) => !(ALLOWED_PROPERTIES as readonly string[]).includes(key))).toEqual([])
    expect(one.properties).toMatchObject({ token: 'phc_layout_check', site, environment: 'production', $process_person_profile: false, $geoip_disable: true })
  }
}
